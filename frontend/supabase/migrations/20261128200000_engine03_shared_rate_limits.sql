-- Shared, per-user fixed-window limits for Engine 03 across API instances.
begin;

create table if not exists public.engine03_rate_limit_windows (
  user_id uuid not null references public.users(id) on delete cascade,
  action text not null
    check (action in ('recording_upload', 'speech_transcribe', 'report_structure')),
  window_started_at timestamptz not null,
  request_count integer not null check (request_count > 0),
  primary key (user_id, action)
);

alter table public.engine03_rate_limit_windows enable row level security;
revoke all on public.engine03_rate_limit_windows
  from public, anon, authenticated, service_role;

create or replace function public.consume_my_engine03_rate_limit(
  p_action text
)
returns table (allowed boolean, retry_after_seconds integer)
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_limit integer;
  v_window_seconds integer := 3600;
  v_window_started_at timestamptz;
  v_request_count integer;
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'An active registered account is required.'
      using errcode = '42501';
  end if;

  case p_action
    when 'recording_upload' then v_limit := 30;
    when 'speech_transcribe' then v_limit := 10;
    when 'report_structure' then v_limit := 20;
    else
      raise exception 'Unsupported Engine 03 rate-limit action.'
        using errcode = '22023';
  end case;

  v_window_started_at := to_timestamp(
    floor(extract(epoch from clock_timestamp()) / v_window_seconds)
      * v_window_seconds
  );

  insert into public.engine03_rate_limit_windows as current_window (
    user_id,
    action,
    window_started_at,
    request_count
  )
  values (v_user_id, p_action, v_window_started_at, 1)
  on conflict (user_id, action) do update
  set
    window_started_at = greatest(
      current_window.window_started_at,
      excluded.window_started_at
    ),
    request_count = case
      when current_window.window_started_at < excluded.window_started_at then 1
      else least(current_window.request_count + 1, v_limit + 1)
    end
  returning
    current_window.window_started_at,
    current_window.request_count
  into v_window_started_at, v_request_count;

  return query
  select
    v_request_count <= v_limit,
    greatest(
      1,
      ceil(
        extract(
          epoch from (
            v_window_started_at
            + make_interval(secs => v_window_seconds)
            - clock_timestamp()
          )
        )
      )::integer
    );
end;
$$;

revoke all on function public.consume_my_engine03_rate_limit(text)
  from public, anon, authenticated;
grant execute on function public.consume_my_engine03_rate_limit(text)
  to authenticated;

commit;

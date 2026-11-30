begin;

alter table public.solutions
  add column if not exists report_id uuid references public.reports(id) on delete cascade;
create index if not exists solutions_report_created_idx
  on public.solutions (report_id, created_at desc)
  where report_id is not null;

create table if not exists public.solution_messages (
  id uuid primary key default gen_random_uuid(),
  solution_id uuid not null references public.solutions(id) on delete cascade,
  sender_id uuid not null references public.users(id) on delete cascade,
  original_text text not null check (char_length(btrim(original_text)) between 1 and 4000),
  original_language_code text not null check (original_language_code in (
    'en-IN', 'ta-IN', 'hi-IN', 'te-IN', 'ml-IN', 'kn-IN', 'bn-IN',
    'mr-IN', 'gu-IN', 'pa-IN', 'od-IN', 'as-IN', 'ur-IN', 'ne-IN',
    'kok-IN', 'ks-IN', 'sd-IN', 'sa-IN', 'sat-IN', 'mni-IN', 'brx-IN',
    'mai-IN', 'doi-IN'
  )),
  target_language_code text not null check (target_language_code in (
    'en-IN', 'ta-IN', 'hi-IN', 'te-IN', 'ml-IN', 'kn-IN', 'bn-IN',
    'mr-IN', 'gu-IN', 'pa-IN', 'od-IN', 'as-IN', 'ur-IN', 'ne-IN',
    'kok-IN', 'ks-IN', 'sd-IN', 'sa-IN', 'sat-IN', 'mni-IN', 'brx-IN',
    'mai-IN', 'doi-IN'
  )),
  translated_text text not null check (char_length(btrim(translated_text)) between 1 and 20000),
  created_at timestamptz not null default now()
);

create index if not exists solution_messages_conversation_idx
  on public.solution_messages (solution_id, created_at);

create table if not exists public.solution_feedback (
  id uuid primary key default gen_random_uuid(),
  solution_id uuid not null references public.solutions(id) on delete cascade,
  reviewer_id uuid not null references public.users(id) on delete cascade,
  rating integer not null check (rating between 1 and 5),
  feedback text check (feedback is null or char_length(btrim(feedback)) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (solution_id, reviewer_id)
);

alter table public.solution_messages enable row level security;
alter table public.solution_feedback enable row level security;
revoke all on public.solution_messages, public.solution_feedback
  from public, anon, authenticated;

create or replace function public.rec_submit_report_solution(
  p_report_id uuid,
  p_solution jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_report public.reports%rowtype;
  v_solution public.solutions%rowtype;
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'An active registered account is required.'
      using errcode = '42501';
  end if;
  select * into v_report from public.reports
  where id = p_report_id and visibility = 'community' and consent is true;
  if not found or v_report.status not in ('open', 'in_progress') then
    raise exception 'The report is not open for solutions.'
      using errcode = '42501';
  end if;
  if jsonb_typeof(p_solution) is distinct from 'object'
    or char_length(btrim(coalesce(p_solution ->> 'expertise', ''))) not between 2 and 300
    or char_length(btrim(coalesce(p_solution ->> 'approach', ''))) not between 5 and 2000
    or char_length(btrim(coalesce(p_solution ->> 'resources', ''))) not between 2 and 1000
    or char_length(btrim(coalesce(p_solution ->> 'timeline', ''))) not between 2 and 200
    or char_length(btrim(coalesce(p_solution ->> 'impact', ''))) not between 5 and 1000
  then
    raise exception 'Invalid solution proposal.' using errcode = '22023';
  end if;

  insert into public.solutions (
    cluster_id, report_id, proposed_by, expertise, approach, resources,
    timeline, impact, status, stage
  )
  values (
    v_report.cluster_id, p_report_id, v_user_id,
    btrim(p_solution ->> 'expertise'), btrim(p_solution ->> 'approach'),
    btrim(p_solution ->> 'resources'), btrim(p_solution ->> 'timeline'),
    btrim(p_solution ->> 'impact'), 'proposed', 'proposed'
  )
  returning * into v_solution;
  return jsonb_build_object(
    'solution_id', v_solution.id,
    'report_id', v_solution.report_id,
    'status', v_solution.status,
    'stage', v_solution.stage,
    'created_at', v_solution.created_at
  );
end;
$$;

create or replace function public.rec_list_report_solutions(p_report_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_solutions jsonb;
begin
  if not exists (
    select 1 from public.reports r where r.id = p_report_id
      and ((r.visibility = 'community' and r.consent is true)
        or (auth.uid() is not null and r.submitter_id = auth.uid()
          and public.is_active_user()))
  ) then
    raise exception 'The report is not accessible.'
      using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'solution_id', s.id,
    'report_id', s.report_id,
    'expertise', s.expertise,
    'approach', s.approach,
    'resources', s.resources,
    'timeline', s.timeline,
    'impact', s.impact,
    'status', s.status,
    'stage', s.stage,
    'created_at', s.created_at,
    'updated_at', s.updated_at
  ) order by s.created_at desc), '[]'::jsonb)
  into v_solutions
  from public.solutions s
  where s.report_id = p_report_id;
  return jsonb_build_object('solutions', v_solutions);
end;
$$;

create or replace function public.rec_update_report_solution(
  p_solution_id uuid,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_solution public.solutions%rowtype;
  v_report_owner uuid;
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'An active registered account is required.'
      using errcode = '42501';
  end if;
  select s.* into v_solution
  from public.solutions s
  where s.id = p_solution_id
  for update;
  if not found then
    raise exception 'The solution was not found.' using errcode = 'P0002';
  end if;
  select r.submitter_id into v_report_owner
  from public.reports r where r.id = v_solution.report_id;

  if v_user_id = v_report_owner
    and v_solution.status = 'proposed'
    and p_status in ('accepted', 'rejected')
  then
    null;
  elsif v_user_id = v_solution.proposed_by
    and v_solution.status = 'accepted'
    and p_status = 'in_progress'
  then
    null;
  elsif v_user_id = v_solution.proposed_by
    and v_solution.status = 'in_progress'
    and p_status = 'completed'
  then
    null;
  else
    raise exception 'The solution status transition is not permitted.'
      using errcode = '42501';
  end if;

  update public.solutions set status = p_status where id = p_solution_id
  returning * into v_solution;
  return jsonb_build_object(
    'solution_id', v_solution.id,
    'report_id', v_solution.report_id,
    'status', v_solution.status,
    'stage', v_solution.stage,
    'updated_at', v_solution.updated_at
  );
end;
$$;

create or replace function public.rec_update_report_status(
  p_report_id uuid,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_report public.reports%rowtype;
begin
  if auth.uid() is null or not public.is_registered_user() then
    raise exception 'An active registered account is required.'
      using errcode = '42501';
  end if;
  select * into v_report from public.reports
  where id = p_report_id and submitter_id = auth.uid()
  for update;
  if not found then
    raise exception 'The report is not accessible.'
      using errcode = '42501';
  end if;
  if p_status not in ('in_progress', 'resolved', 'closed')
    or (p_status = 'in_progress' and not exists (
      select 1 from public.solutions s where s.report_id = p_report_id
        and s.status in ('accepted', 'in_progress', 'completed')
    ))
    or (p_status = 'resolved' and not exists (
      select 1 from public.solutions s where s.report_id = p_report_id
        and s.status = 'completed'
    ))
  then
    raise exception 'The report status transition is not permitted.'
      using errcode = '22023';
  end if;
  update public.reports set status = p_status where id = p_report_id
  returning * into v_report;
  return jsonb_build_object(
    'report_id', v_report.id,
    'status', v_report.status
  );
end;
$$;

create or replace function public.rec_get_solution_message_target(
  p_solution_id uuid
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_recipient_id uuid;
  v_language text;
begin
  select case
      when s.proposed_by = auth.uid() then r.submitter_id
      else s.proposed_by
    end
  into v_recipient_id
  from public.solutions s
  join public.reports r on r.id = s.report_id
  where s.id = p_solution_id
    and auth.uid() in (s.proposed_by, r.submitter_id)
    and public.is_active_user();
  if not found or v_recipient_id is null then
    raise exception 'The conversation is not accessible.'
      using errcode = '42501';
  end if;
  select preferred_language into v_language
  from public.user_profiles where user_id = v_recipient_id;
  return case v_language
    when 'en' then 'en-IN'
    when 'hi' then 'hi-IN'
    else coalesce(v_language, 'en-IN')
  end;
end;
$$;

create or replace function public.rec_send_solution_message(
  p_solution_id uuid,
  p_original_text text,
  p_original_language_code text,
  p_target_language_code text,
  p_translated_text text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_message public.solution_messages%rowtype;
  v_target_language text;
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'An active registered account is required.'
      using errcode = '42501';
  end if;
  v_target_language := public.rec_get_solution_message_target(p_solution_id);
  if p_target_language_code is distinct from v_target_language
    or char_length(btrim(coalesce(p_original_text, ''))) not between 1 and 4000
    or char_length(btrim(coalesce(p_translated_text, ''))) not between 1 and 20000
    or p_original_language_code is null
    or p_original_language_code not in (
      'en-IN', 'ta-IN', 'hi-IN', 'te-IN', 'ml-IN', 'kn-IN', 'bn-IN',
      'mr-IN', 'gu-IN', 'pa-IN', 'od-IN', 'as-IN', 'ur-IN', 'ne-IN',
      'kok-IN', 'ks-IN', 'sd-IN', 'sa-IN', 'sat-IN', 'mni-IN', 'brx-IN',
      'mai-IN', 'doi-IN'
    )
  then
    raise exception 'Invalid translated message.'
      using errcode = '22023';
  end if;
  insert into public.solution_messages (
    solution_id, sender_id, original_text, original_language_code,
    target_language_code, translated_text
  )
  values (
    p_solution_id, v_user_id, btrim(p_original_text),
    p_original_language_code, p_target_language_code, btrim(p_translated_text)
  )
  returning * into v_message;
  return jsonb_build_object(
    'id', v_message.id,
    'solution_id', v_message.solution_id,
    'sender_id', v_message.sender_id,
    'original_text', v_message.original_text,
    'original_language_code', v_message.original_language_code,
    'target_language_code', v_message.target_language_code,
    'translated_text', v_message.translated_text,
    'created_at', v_message.created_at
  );
end;
$$;

create or replace function public.rec_list_solution_messages(p_solution_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_messages jsonb;
begin
  if not exists (
    select 1 from public.solutions s
    join public.reports r on r.id = s.report_id
    where s.id = p_solution_id
      and auth.uid() in (s.proposed_by, r.submitter_id)
      and public.is_active_user()
  ) then
    raise exception 'The conversation is not accessible.'
      using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'sender_id', m.sender_id,
    'original_text', m.original_text,
    'original_language_code', m.original_language_code,
    'target_language_code', m.target_language_code,
    'translated_text', m.translated_text,
    'created_at', m.created_at
  ) order by m.created_at), '[]'::jsonb)
  into v_messages
  from public.solution_messages m where m.solution_id = p_solution_id;
  return jsonb_build_object('messages', v_messages);
end;
$$;

create or replace function public.rec_submit_solution_feedback(
  p_solution_id uuid,
  p_rating integer,
  p_feedback text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_feedback public.solution_feedback%rowtype;
begin
  if auth.uid() is null or not public.is_registered_user() then
    raise exception 'An active registered account is required.'
      using errcode = '42501';
  end if;
  if p_rating not between 1 and 5
    or (p_feedback is not null and char_length(btrim(p_feedback)) > 1000)
    or not exists (
      select 1 from public.solutions s
      join public.reports r on r.id = s.report_id
      where s.id = p_solution_id and r.submitter_id = auth.uid()
        and s.status = 'completed'
    )
  then
    raise exception 'Feedback is not permitted.'
      using errcode = '42501';
  end if;
  insert into public.solution_feedback (solution_id, reviewer_id, rating, feedback)
  values (p_solution_id, auth.uid(), p_rating, nullif(btrim(p_feedback), ''))
  on conflict (solution_id, reviewer_id) do update
    set rating = excluded.rating, feedback = excluded.feedback, updated_at = now()
  returning * into v_feedback;
  return jsonb_build_object(
    'solution_id', v_feedback.solution_id,
    'rating', v_feedback.rating,
    'feedback', v_feedback.feedback,
    'updated_at', v_feedback.updated_at
  );
end;
$$;

revoke all on function public.rec_submit_report_solution(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.rec_submit_report_solution(uuid, jsonb)
  to authenticated;
revoke all on function public.rec_list_report_solutions(uuid)
  from public, anon, authenticated;
grant execute on function public.rec_list_report_solutions(uuid)
  to anon, authenticated;
revoke all on function public.rec_update_report_solution(uuid, text)
  from public, anon, authenticated;
grant execute on function public.rec_update_report_solution(uuid, text)
  to authenticated;
revoke all on function public.rec_update_report_status(uuid, text)
  from public, anon, authenticated;
grant execute on function public.rec_update_report_status(uuid, text)
  to authenticated;
revoke all on function public.rec_get_solution_message_target(uuid)
  from public, anon, authenticated;
grant execute on function public.rec_get_solution_message_target(uuid)
  to authenticated;
revoke all on function public.rec_send_solution_message(uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.rec_send_solution_message(uuid, text, text, text, text)
  to authenticated;
revoke all on function public.rec_list_solution_messages(uuid)
  from public, anon, authenticated;
grant execute on function public.rec_list_solution_messages(uuid)
  to authenticated;
revoke all on function public.rec_submit_solution_feedback(uuid, integer, text)
  from public, anon, authenticated;
grant execute on function public.rec_submit_solution_feedback(uuid, integer, text)
  to authenticated;

commit;

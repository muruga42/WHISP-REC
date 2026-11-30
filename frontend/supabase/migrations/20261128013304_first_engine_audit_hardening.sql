-- Hardening identified during the First Engine final audit.
begin;

create or replace function public.complete_my_registration(
  p_full_name text,
  p_roles public.platform_role[],
  p_reporting_privacy public.reporting_privacy,
  p_terms_accepted boolean
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_registration_pending boolean;
begin
  if v_user_id is null or not public.is_active_user() then
    raise exception 'An active authenticated account is required.'
      using errcode = '42501';
  end if;
  if p_terms_accepted is distinct from true then
    raise exception 'Terms acceptance is required.';
  end if;

  select terms_accepted_at is null
  into v_registration_pending
  from public.users
  where id = v_user_id
  for update;

  if v_registration_pending is null then
    raise exception 'The authenticated account was not found.'
      using errcode = '42501';
  end if;

  if v_registration_pending then
    perform public.update_my_profile(
      p_full_name,
      null,
      'en',
      p_reporting_privacy,
      null,
      p_roles
    );

    update public.users
    set terms_accepted_at = now()
    where id = v_user_id
      and terms_accepted_at is null;
  end if;
end;
$$;

create or replace function public.admin_update_user(
  p_user_id uuid,
  p_account_status public.account_status default null,
  p_roles public.platform_role[] default null
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_admin_id uuid := auth.uid();
begin
  if v_admin_id is null
    or not public.is_active_user()
    or not public.is_administrator()
  then
    raise exception 'An active administrator account is required.'
      using errcode = '42501';
  end if;
  if p_user_id is null or (p_account_status is null and p_roles is null) then
    raise exception 'A target user and an update are required.';
  end if;
  if p_roles is not null and (
    cardinality(p_roles) not between 1 and 9
    or exists (select 1 from unnest(p_roles) as requested(role) where role is null)
    or cardinality(p_roles) <> (
      select count(distinct role)::integer
      from unnest(p_roles) as requested(role)
    )
  ) then
    raise exception 'Invalid administrative roles.';
  end if;
  if p_user_id = v_admin_id and p_account_status is not null
    and p_account_status <> 'active'
  then
    raise exception 'An administrator cannot suspend or disable their own account.'
      using errcode = '42501';
  end if;
  if p_user_id = v_admin_id and p_roles is not null
    and not ('Administrator'::public.platform_role = any(p_roles))
  then
    raise exception 'An administrator cannot remove their own administrator role.'
      using errcode = '42501';
  end if;

  if p_account_status is not null then
    update public.users
    set account_status = p_account_status
    where id = p_user_id;
    if not found then
      raise exception 'Target user not found.';
    end if;
  elsif not exists (select 1 from public.users where id = p_user_id) then
    raise exception 'Target user not found.';
  end if;

  if p_roles is not null then
    delete from public.user_roles where user_id = p_user_id;
    insert into public.user_roles (user_id, role)
    select p_user_id, requested.role
    from unnest(p_roles) as requested(role);
  end if;
end;
$$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.reports'::regclass
      and conname = 'reports_location_text_length'
  ) then
    alter table public.reports
      add constraint reports_location_text_length
      check (
        location_text is null
        or char_length(btrim(location_text)) between 2 and 160
      ) not valid;
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.reports'::regclass
      and conname = 'reports_responsible_party_length'
  ) then
    alter table public.reports
      add constraint reports_responsible_party_length
      check (
        responsible_party is null
        or char_length(btrim(responsible_party)) between 2 and 120
      ) not valid;
  end if;
end;
$$;

commit;

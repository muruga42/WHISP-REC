-- Additive multi-stakeholder identity and organization verification.
-- Apply only to an isolated local or reviewed staging project.
begin;

create table if not exists public.user_capabilities (
  user_id uuid not null references public.users(id) on delete cascade,
  capability text not null check (capability in (
    'citizen', 'individual_solver', 'developer', 'researcher', 'student'
  )),
  created_at timestamptz not null default now(),
  primary key (user_id, capability)
);

create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 160),
  organization_type text not null check (
    organization_type in ('ngo', 'government', 'company')
  ),
  description text not null check (char_length(btrim(description)) between 20 and 2000),
  website text check (
    website is null
    or (char_length(website) <= 500 and website ~* '^https://[^[:space:]]+$')
  ),
  region text not null check (char_length(btrim(region)) between 2 and 160),
  created_by uuid not null references public.users(id) on delete restrict,
  verification_status text not null default 'unverified' check (
    verification_status in ('unverified', 'pending', 'verified', 'rejected')
  ),
  verification_submitted_at timestamptz,
  verification_reviewed_at timestamptz,
  verification_reviewed_by uuid references public.users(id) on delete set null,
  verification_note text check (
    verification_note is null or char_length(btrim(verification_note)) <= 1000
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint organizations_submission_check check (
    verification_status <> 'pending'
    or verification_submitted_at is not null
  ),
  constraint organizations_review_check check (
    (
      verification_status in ('verified', 'rejected')
      and verification_reviewed_at is not null
      and verification_reviewed_by is not null
    )
    or (
      verification_status not in ('verified', 'rejected')
      and verification_reviewed_at is null
      and verification_reviewed_by is null
    )
  )
);

alter table public.organizations
  drop constraint if exists organizations_check,
  drop constraint if exists organizations_check1,
  drop constraint if exists organizations_submission_check,
  drop constraint if exists organizations_review_check;
alter table public.organizations
  add constraint organizations_submission_check check (
    verification_status <> 'pending'
    or verification_submitted_at is not null
  ),
  add constraint organizations_review_check check (
    (
      verification_status in ('verified', 'rejected')
      and verification_reviewed_at is not null
      and verification_reviewed_by is not null
    )
    or (
      verification_status not in ('verified', 'rejected')
      and verification_reviewed_at is null
      and verification_reviewed_by is null
    )
  );

create table if not exists public.organization_memberships (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  member_role text not null check (member_role in ('owner', 'admin', 'member')),
  created_at timestamptz not null default now(),
  unique (organization_id, user_id)
);

create table if not exists public.identity_audit_log (
  id bigint generated always as identity primary key,
  actor_user_id uuid references public.users(id) on delete set null,
  event_type text not null check (char_length(event_type) between 3 and 100),
  entity_type text not null check (char_length(entity_type) between 3 and 80),
  entity_id uuid,
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now()
);

create index if not exists organization_memberships_user_idx
  on public.organization_memberships (user_id, organization_id);
create index if not exists organizations_verification_queue_idx
  on public.organizations (verification_status, created_at)
  where verification_status = 'pending';
create index if not exists identity_audit_log_created_idx
  on public.identity_audit_log (created_at desc);
create index if not exists identity_audit_log_entity_idx
  on public.identity_audit_log (entity_type, entity_id, created_at desc);

drop trigger if exists organizations_set_updated_at on public.organizations;
create trigger organizations_set_updated_at
before update on public.organizations
for each row execute function public.set_updated_at();

alter table public.user_capabilities enable row level security;
alter table public.organizations enable row level security;
alter table public.organization_memberships enable row level security;
alter table public.identity_audit_log enable row level security;

drop policy if exists user_capabilities_read_own_or_admin
  on public.user_capabilities;
create policy user_capabilities_read_own_or_admin
on public.user_capabilities for select to authenticated
using (
  (auth.uid() = user_id and public.is_active_user())
  or (public.is_administrator() and public.is_active_user())
);

drop policy if exists organizations_read_member_or_admin on public.organizations;
create policy organizations_read_member_or_admin
on public.organizations for select to authenticated
using (
  exists (
    select 1
    from public.organization_memberships membership
    where membership.organization_id = organizations.id
      and membership.user_id = auth.uid()
      and public.is_active_user()
  )
  or (public.is_administrator() and public.is_active_user())
);

drop policy if exists organization_memberships_read_own_or_admin
  on public.organization_memberships;
create policy organization_memberships_read_own_or_admin
on public.organization_memberships for select to authenticated
using (
  (auth.uid() = user_id and public.is_active_user())
  or (public.is_administrator() and public.is_active_user())
);

drop policy if exists identity_audit_read_admin on public.identity_audit_log;
create policy identity_audit_read_admin
on public.identity_audit_log for select to authenticated
using (public.is_administrator() and public.is_active_user());

revoke all on public.user_capabilities, public.organizations,
  public.organization_memberships, public.identity_audit_log
  from public, anon, authenticated;
grant select on public.user_capabilities, public.organizations,
  public.organization_memberships, public.identity_audit_log to authenticated;

-- Existing account types are copied as non-privileged capabilities. Legacy NGO
-- labels are deliberately not treated as verified organization membership.
insert into public.user_capabilities (user_id, capability)
select id, 'citizen'
from public.users
on conflict (user_id, capability) do nothing;

insert into public.user_capabilities (user_id, capability)
select distinct user_id,
  case role when 'Student' then 'student' else 'developer' end
from public.user_roles
where role in ('Student', 'Developer')
on conflict (user_id, capability) do nothing;

create or replace function public.audit_identity_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_actor uuid := auth.uid();
  v_entity_id uuid;
  v_event_type text;
  v_entity_type text;
  v_details jsonb := '{}'::jsonb;
begin
  if tg_table_name = 'user_roles' then
    v_entity_id := coalesce(new.user_id, old.user_id);
    v_entity_type := 'user_role';
    v_event_type := case when tg_op = 'DELETE' then 'role.revoked' else 'role.assigned' end;
    v_details := jsonb_build_object(
      'role', coalesce(new.role::text, old.role::text),
      'operation', lower(tg_op)
    );
  elsif tg_table_name = 'user_capabilities' then
    v_entity_id := coalesce(new.user_id, old.user_id);
    v_entity_type := 'user_capability';
    v_event_type := case
      when tg_op = 'DELETE' then 'capability.removed'
      else 'capability.declared'
    end;
    v_details := jsonb_build_object(
      'capability', coalesce(new.capability, old.capability),
      'operation', lower(tg_op)
    );
  elsif tg_table_name = 'organizations' then
    v_entity_id := coalesce(new.id, old.id);
    v_entity_type := 'organization';
    if tg_op = 'INSERT' then
      v_event_type := 'organization.created';
      v_details := jsonb_build_object(
        'organization_type', new.organization_type,
        'verification_status', new.verification_status
      );
    elsif old.verification_status is distinct from new.verification_status then
      v_event_type := 'organization.verification_changed';
      v_details := jsonb_build_object(
        'previous_status', old.verification_status,
        'new_status', new.verification_status
      );
    else
      v_event_type := 'organization.updated';
      v_details := jsonb_build_object('organization_type', new.organization_type);
    end if;
  elsif tg_table_name = 'organization_memberships' then
    v_entity_id := coalesce(new.organization_id, old.organization_id);
    v_entity_type := 'organization_membership';
    v_event_type := case
      when tg_op = 'DELETE' then 'organization.member_removed'
      when tg_op = 'INSERT' then 'organization.member_added'
      else 'organization.member_role_changed'
    end;
    v_details := jsonb_build_object(
      'user_id', coalesce(new.user_id, old.user_id),
      'member_role', coalesce(new.member_role, old.member_role),
      'operation', lower(tg_op)
    );
  elsif tg_table_name = 'user_profiles' then
    v_entity_id := coalesce(new.user_id, old.user_id);
    v_entity_type := 'user_profile';
    v_event_type := 'profile.updated';
    v_details := jsonb_build_object(
      'changed_fields', to_jsonb(array_remove(array[
        case when old.profile_picture is distinct from new.profile_picture
          then 'profile_picture' end,
        case when old.preferred_language is distinct from new.preferred_language
          then 'preferred_language' end,
        case when old.bio is distinct from new.bio then 'bio' end,
        case when old.reporting_privacy is distinct from new.reporting_privacy
          then 'reporting_privacy' end
      ], null))
    );
  elsif tg_table_name = 'users' then
    v_entity_id := coalesce(new.id, old.id);
    v_entity_type := 'user_account';
    if old.account_status is distinct from new.account_status then
      v_event_type := 'account.status_changed';
      v_details := jsonb_build_object(
        'previous_status', old.account_status,
        'new_status', new.account_status
      );
    else
      v_event_type := 'account.profile_changed';
      v_details := jsonb_build_object(
        'full_name_changed', old.full_name is distinct from new.full_name
      );
    end if;
  else
    raise exception 'Unsupported identity audit source table.';
  end if;

  insert into public.identity_audit_log (
    actor_user_id, event_type, entity_type, entity_id, details
  )
  values (v_actor, v_event_type, v_entity_type, v_entity_id, v_details);

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists user_roles_audit_identity on public.user_roles;
create trigger user_roles_audit_identity
after insert or delete on public.user_roles
for each row execute function public.audit_identity_change();

drop trigger if exists user_capabilities_audit_identity on public.user_capabilities;
create trigger user_capabilities_audit_identity
after insert or delete on public.user_capabilities
for each row execute function public.audit_identity_change();

drop trigger if exists organizations_audit_identity on public.organizations;
create trigger organizations_audit_identity
after insert or update on public.organizations
for each row execute function public.audit_identity_change();

drop trigger if exists organization_memberships_audit_identity
  on public.organization_memberships;
create trigger organization_memberships_audit_identity
after insert or update or delete on public.organization_memberships
for each row execute function public.audit_identity_change();

drop trigger if exists users_audit_account_status on public.users;
create trigger users_audit_account_status
after update of account_status, full_name on public.users
for each row
when (
  old.account_status is distinct from new.account_status
  or old.full_name is distinct from new.full_name
)
execute function public.audit_identity_change();

drop trigger if exists user_profiles_audit_identity on public.user_profiles;
create trigger user_profiles_audit_identity
after update on public.user_profiles
for each row execute function public.audit_identity_change();

create or replace function public.set_my_capabilities(p_capabilities text[])
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'A registered authenticated account is required.'
      using errcode = '42501';
  end if;
  if p_capabilities is null
    or cardinality(p_capabilities) not between 1 and 5
    or exists (
      select 1 from unnest(p_capabilities) as requested(capability)
      where capability is null
        or capability not in (
          'citizen', 'individual_solver', 'developer', 'researcher', 'student'
        )
    )
    or cardinality(p_capabilities) <> (
      select count(distinct capability)::integer
      from unnest(p_capabilities) as requested(capability)
    )
  then
    raise exception 'Invalid capability selection.';
  end if;

  delete from public.user_capabilities where user_id = v_user_id;
  insert into public.user_capabilities (user_id, capability)
  select v_user_id, requested.capability
  from unnest(p_capabilities) as requested(capability);
end;
$$;

create or replace function public.complete_my_identity_registration(
  p_full_name text,
  p_roles public.platform_role[],
  p_reporting_privacy public.reporting_privacy,
  p_terms_accepted boolean,
  p_capabilities text[]
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  perform public.complete_my_registration(
    p_full_name, p_roles, p_reporting_privacy, p_terms_accepted
  );
  perform public.set_my_capabilities(p_capabilities);
end;
$$;

create or replace function public.update_my_identity_profile(
  p_full_name text,
  p_bio text,
  p_preferred_language text,
  p_reporting_privacy public.reporting_privacy,
  p_profile_picture text,
  p_roles public.platform_role[],
  p_capabilities text[]
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  perform public.update_my_profile(
    p_full_name, p_bio, p_preferred_language, p_reporting_privacy,
    p_profile_picture, p_roles
  );
  if p_capabilities is not null then
    perform public.set_my_capabilities(p_capabilities);
  end if;
end;
$$;

create or replace function public.create_my_organization(
  p_name text,
  p_organization_type text,
  p_description text,
  p_website text,
  p_region text
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_organization_id uuid;
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'A registered authenticated account is required.'
      using errcode = '42501';
  end if;
  if char_length(btrim(coalesce(p_name, ''))) not between 2 and 160
    or p_organization_type not in ('ngo', 'government', 'company')
    or char_length(btrim(coalesce(p_description, ''))) not between 20 and 2000
    or char_length(btrim(coalesce(p_region, ''))) not between 2 and 160
    or (
      p_website is not null
      and (char_length(p_website) > 500 or p_website !~* '^https://[^[:space:]]+$')
    )
  then
    raise exception 'Invalid organization profile.';
  end if;

  insert into public.organizations (
    name, organization_type, description, website, region, created_by
  )
  values (
    btrim(p_name), p_organization_type, btrim(p_description),
    nullif(btrim(p_website), ''), btrim(p_region), v_user_id
  )
  returning id into v_organization_id;

  insert into public.organization_memberships (
    organization_id, user_id, member_role
  )
  values (v_organization_id, v_user_id, 'owner');

  return v_organization_id;
end;
$$;

create or replace function public.list_my_organizations()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_result jsonb;
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'A registered authenticated account is required.'
      using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', organization.id,
    'name', organization.name,
    'organization_type', organization.organization_type,
    'description', organization.description,
    'website', organization.website,
    'region', organization.region,
    'verification_status', organization.verification_status,
    'verification_submitted_at', organization.verification_submitted_at,
    'verification_reviewed_at', organization.verification_reviewed_at,
    'verification_note', organization.verification_note,
    'member_role', membership.member_role,
    'created_at', organization.created_at
  ) order by organization.created_at desc), '[]'::jsonb)
  into v_result
  from public.organization_memberships membership
  join public.organizations organization
    on organization.id = membership.organization_id
  where membership.user_id = v_user_id;

  return v_result;
end;
$$;

create or replace function public.submit_my_organization_verification(
  p_organization_id uuid
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'A registered authenticated account is required.'
      using errcode = '42501';
  end if;

  update public.organizations organization
  set verification_status = 'pending',
      verification_submitted_at = now(),
      verification_reviewed_at = null,
      verification_reviewed_by = null,
      verification_note = null
  where organization.id = p_organization_id
    and organization.verification_status in ('unverified', 'rejected')
    and exists (
      select 1 from public.organization_memberships membership
      where membership.organization_id = organization.id
        and membership.user_id = v_user_id
        and membership.member_role in ('owner', 'admin')
    );

  if not found then
    raise exception 'Organization is unavailable or cannot be submitted.'
      using errcode = '42501';
  end if;
end;
$$;

create or replace function public.list_organization_verification_queue()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_result jsonb;
begin
  if auth.uid() is null or not public.is_active_user()
    or not public.is_administrator()
  then
    raise exception 'An active administrator account is required.'
      using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', organization.id,
    'name', organization.name,
    'organization_type', organization.organization_type,
    'description', organization.description,
    'website', organization.website,
    'region', organization.region,
    'created_by', organization.created_by,
    'verification_submitted_at', organization.verification_submitted_at
  ) order by organization.verification_submitted_at), '[]'::jsonb)
  into v_result
  from public.organizations organization
  where organization.verification_status = 'pending';

  return v_result;
end;
$$;

create or replace function public.review_organization_verification(
  p_organization_id uuid,
  p_decision text,
  p_note text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null or not public.is_active_user()
    or not public.is_administrator()
  then
    raise exception 'An active administrator account is required.'
      using errcode = '42501';
  end if;
  if p_decision not in ('verified', 'rejected')
    or char_length(btrim(coalesce(p_note, ''))) not between 5 and 1000
  then
    raise exception 'A valid verification decision and review note are required.';
  end if;

  update public.organizations organization
  set verification_status = p_decision,
      verification_reviewed_at = now(),
      verification_reviewed_by = v_user_id,
      verification_note = btrim(p_note)
  where organization.id = p_organization_id
    and organization.verification_status = 'pending'
    and organization.created_by <> v_user_id
    and not exists (
      select 1 from public.organization_memberships membership
      where membership.organization_id = organization.id
        and membership.user_id = v_user_id
    );

  if not found then
    raise exception 'Organization is unavailable or cannot be reviewed.'
      using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.audit_identity_change() from public, anon, authenticated;
revoke all on function public.set_my_capabilities(text[]) from public, anon, authenticated;
revoke all on function public.complete_my_identity_registration(
  text, public.platform_role[], public.reporting_privacy, boolean, text[]
) from public, anon, authenticated;
revoke all on function public.update_my_identity_profile(
  text, text, text, public.reporting_privacy, text, public.platform_role[], text[]
) from public, anon, authenticated;
revoke all on function public.create_my_organization(text, text, text, text, text)
  from public, anon, authenticated;
revoke all on function public.list_my_organizations() from public, anon, authenticated;
revoke all on function public.submit_my_organization_verification(uuid)
  from public, anon, authenticated;
revoke all on function public.list_organization_verification_queue()
  from public, anon, authenticated;
revoke all on function public.review_organization_verification(uuid, text, text)
  from public, anon, authenticated;

grant execute on function public.set_my_capabilities(text[]) to authenticated;
grant execute on function public.complete_my_identity_registration(
  text, public.platform_role[], public.reporting_privacy, boolean, text[]
) to authenticated;
grant execute on function public.update_my_identity_profile(
  text, text, text, public.reporting_privacy, text, public.platform_role[], text[]
) to authenticated;
grant execute on function public.create_my_organization(text, text, text, text, text)
  to authenticated;
grant execute on function public.list_my_organizations() to authenticated;
grant execute on function public.submit_my_organization_verification(uuid)
  to authenticated;
grant execute on function public.list_organization_verification_queue()
  to authenticated;
grant execute on function public.review_organization_verification(uuid, text, text)
  to authenticated;

commit;

-- WhisperFlow AI application schema.
-- Apply only to a development/staging project after reviewing the data preflight.
-- This migration is additive to the legacy schema and does not delete records.

do $$
begin
  create type public.account_status as enum ('active', 'suspended', 'disabled');
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  create type public.reporting_privacy as enum ('public', 'private', 'anonymous');
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  create type public.platform_role as enum (
    'Citizen',
    'Farmer',
    'Shop Owner',
    'Student',
    'Developer',
    'Engineer',
    'NGO',
    'Expert',
    'Administrator'
  );
exception
  when duplicate_object then null;
end;
$$;

create table if not exists public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null check (char_length(btrim(full_name)) between 2 and 100),
  account_status public.account_status not null default 'active',
  terms_accepted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.users(id) on delete cascade,
  profile_picture text,
  preferred_language text not null default 'en'
    check (preferred_language in ('en', 'hi')),
  bio text check (bio is null or char_length(btrim(bio)) <= 500),
  reporting_privacy public.reporting_privacy not null default 'private',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  role public.platform_role not null,
  created_at timestamptz not null default now(),
  unique (user_id, role)
);

create table if not exists public.clusters (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('public', 'personal', 'business')),
  category text not null check (category in (
    'water', 'roads', 'electricity', 'sanitation', 'transport', 'safety',
    'education', 'health', 'career', 'finance', 'accessibility', 'legal',
    'customers', 'marketing', 'operations', 'staffing', 'funding', 'compliance'
  )),
  label text not null,
  centroid_lat double precision,
  centroid_lng double precision,
  tag_set text[] not null default '{}',
  report_count integer not null default 0 check (report_count >= 0),
  unique_contributor_count integer not null default 0
    check (unique_contributor_count >= 0),
  status text not null default 'open' check (status in ('open', 'closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((centroid_lat is null) = (centroid_lng is null)),
  check (centroid_lat is null or centroid_lat between -90 and 90),
  check (centroid_lng is null or centroid_lng between -180 and 180)
);

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  -- Kept for legacy seeded rows and deduplication compatibility. New RPC
  -- submissions generate this value server-side; it is not an auth identity.
  contributor_id uuid not null,
  submitter_id uuid references public.users(id) on delete set null,
  reporter_privacy public.reporting_privacy not null default 'private',
  scope text not null check (scope in ('public', 'personal', 'business')),
  transcript text not null
    check (char_length(btrim(transcript)) between 5 and 6000),
  title text not null check (char_length(btrim(title)) between 3 and 120),
  summary text not null check (char_length(btrim(summary)) between 10 and 800),
  category text not null,
  severity integer not null check (severity between 1 and 5),
  severity_reason text not null
    constraint reports_severity_reason_length
    check (char_length(btrim(severity_reason)) between 3 and 300),
  location_text text,
  lat double precision,
  lng double precision,
  responsible_party text,
  language text not null
    constraint reports_language_length
    check (char_length(btrim(language)) between 2 and 40),
  tags text[] not null check (cardinality(tags) between 3 and 6),
  tag_set text[] not null default '{}',
  visibility text not null check (visibility in ('private', 'community')),
  consent boolean not null check (consent),
  cluster_id uuid references public.clusters(id),
  created_at timestamptz not null default now(),
  check (
    (scope = 'public'
      and category in ('water', 'roads', 'electricity', 'sanitation', 'transport', 'safety')
      and location_text is not null
      and char_length(btrim(location_text)) > 0)
    or
    (scope = 'personal'
      and category in ('education', 'health', 'career', 'finance', 'accessibility', 'legal')
      and location_text is null and lat is null and lng is null)
    or
    (scope = 'business'
      and category in ('customers', 'marketing', 'operations', 'staffing', 'funding', 'compliance')
      and location_text is null and lat is null and lng is null)
  ),
  check ((lat is null) = (lng is null)),
  check (lat is null or lat between -90 and 90),
  check (lng is null or lng between -180 and 180),
  unique (cluster_id, contributor_id)
);

create table if not exists public.solutions (
  id uuid primary key default gen_random_uuid(),
  cluster_id uuid not null references public.clusters(id),
  proposed_by uuid references public.users(id) on delete set null,
  expertise text not null check (char_length(btrim(expertise)) between 2 and 300),
  approach text not null check (char_length(btrim(approach)) between 5 and 2000),
  resources text not null check (char_length(btrim(resources)) between 2 and 1000),
  timeline text not null check (char_length(btrim(timeline)) between 2 and 200),
  impact text not null check (char_length(btrim(impact)) between 5 and 1000),
  status text not null default 'proposed'
    constraint solutions_status_allowed
    check (status in ('proposed', 'accepted', 'in_progress', 'completed', 'rejected')),
  stage text not null default 'discovered'
    constraint solutions_stage_allowed
    check (stage in ('discovered', 'matched', 'proposed', 'developed', 'security_review', 'delivered')),
  constraint solutions_expertise_length
    check (char_length(btrim(expertise)) between 2 and 300),
  constraint solutions_approach_length
    check (char_length(btrim(approach)) between 5 and 2000),
  constraint solutions_resources_length
    check (char_length(btrim(resources)) between 2 and 1000),
  constraint solutions_timeline_length
    check (char_length(btrim(timeline)) between 2 and 200),
  constraint solutions_impact_length
    check (char_length(btrim(impact)) between 5 and 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Upgrade older installations without dropping their existing columns or rows.
alter table public.clusters
  add column if not exists updated_at timestamptz not null default now();
alter table public.reports
  add column if not exists submitter_id uuid;
alter table public.reports
  add column if not exists reporter_privacy public.reporting_privacy not null default 'private';
alter table public.solutions
  add column if not exists proposed_by uuid;
alter table public.solutions
  add column if not exists updated_at timestamptz not null default now();
alter table public.users
  add column if not exists terms_accepted_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.reports'::regclass
      and conname = 'reports_severity_reason_length'
  ) then
    alter table public.reports
      add constraint reports_severity_reason_length
      check (char_length(btrim(severity_reason)) between 3 and 300) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.reports'::regclass
      and conname = 'reports_language_length'
  ) then
    alter table public.reports
      add constraint reports_language_length
      check (char_length(btrim(language)) between 2 and 40) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.solutions'::regclass
      and conname = 'solutions_status_allowed'
  ) then
    alter table public.solutions
      add constraint solutions_status_allowed
      check (status in ('proposed', 'accepted', 'in_progress', 'completed', 'rejected')) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.solutions'::regclass
      and conname = 'solutions_stage_allowed'
  ) then
    alter table public.solutions
      add constraint solutions_stage_allowed
      check (stage in ('discovered', 'matched', 'proposed', 'developed', 'security_review', 'delivered')) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.solutions'::regclass
      and conname = 'solutions_expertise_length'
  ) then
    alter table public.solutions
      add constraint solutions_expertise_length
      check (char_length(btrim(expertise)) between 2 and 300) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.solutions'::regclass
      and conname = 'solutions_approach_length'
  ) then
    alter table public.solutions
      add constraint solutions_approach_length
      check (char_length(btrim(approach)) between 5 and 2000) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.solutions'::regclass
      and conname = 'solutions_resources_length'
  ) then
    alter table public.solutions
      add constraint solutions_resources_length
      check (char_length(btrim(resources)) between 2 and 1000) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.solutions'::regclass
      and conname = 'solutions_timeline_length'
  ) then
    alter table public.solutions
      add constraint solutions_timeline_length
      check (char_length(btrim(timeline)) between 2 and 200) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.solutions'::regclass
      and conname = 'solutions_impact_length'
  ) then
    alter table public.solutions
      add constraint solutions_impact_length
      check (char_length(btrim(impact)) between 5 and 1000) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.reports'::regclass
      and conname = 'reports_submitter_id_fkey'
  ) then
    alter table public.reports
      add constraint reports_submitter_id_fkey
      foreign key (submitter_id) references public.users(id)
      on delete set null not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.solutions'::regclass
      and conname = 'solutions_proposed_by_fkey'
  ) then
    alter table public.solutions
      add constraint solutions_proposed_by_fkey
      foreign key (proposed_by) references public.users(id)
      on delete set null not valid;
  end if;
end;
$$;

create index if not exists users_status_idx
  on public.users (account_status);
create index if not exists user_roles_user_idx
  on public.user_roles (user_id);
create index if not exists clusters_scope_category_created_idx
  on public.clusters (scope, category, created_at desc);
create index if not exists clusters_tag_set_gin_idx
  on public.clusters using gin (tag_set);
create index if not exists reports_cluster_created_idx
  on public.reports (cluster_id, created_at desc);
create index if not exists reports_submitter_idx
  on public.reports (submitter_id, created_at desc)
  where submitter_id is not null;
create unique index if not exists reports_cluster_submitter_uidx
  on public.reports (cluster_id, submitter_id)
  where submitter_id is not null;
create index if not exists solutions_cluster_created_idx
  on public.solutions (cluster_id, created_at desc);
create index if not exists solutions_proposed_by_idx
  on public.solutions (proposed_by, created_at desc)
  where proposed_by is not null;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists users_set_updated_at on public.users;
create trigger users_set_updated_at
before update on public.users
for each row execute function public.set_updated_at();

drop trigger if exists user_profiles_set_updated_at on public.user_profiles;
create trigger user_profiles_set_updated_at
before update on public.user_profiles
for each row execute function public.set_updated_at();

drop trigger if exists clusters_set_updated_at on public.clusters;
create trigger clusters_set_updated_at
before update on public.clusters
for each row execute function public.set_updated_at();

drop trigger if exists solutions_set_updated_at on public.solutions;
create trigger solutions_set_updated_at
before update on public.solutions
for each row execute function public.set_updated_at();

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_email text := lower(btrim(new.email));
  v_full_name text := coalesce(
    nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), '')
  );
begin
  if v_email is null or v_full_name is null then
    raise exception 'An email address and full name are required.';
  end if;

  insert into public.users (id, email, full_name, created_at)
  values (new.id, v_email, v_full_name, coalesce(new.created_at, now()))
  on conflict (id) do update
    set email = excluded.email;

  insert into public.user_profiles (user_id)
  values (new.id)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

create or replace function public.sync_auth_user_email()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  update public.users
  set email = lower(btrim(new.email))
  where id = new.id
    and new.email is not null;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_auth_user();

drop trigger if exists on_auth_user_email_updated on auth.users;
create trigger on_auth_user_email_updated
after update of email on auth.users
for each row
when (old.email is distinct from new.email)
execute function public.sync_auth_user_email();

create or replace function public.is_administrator()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select exists (
    select 1
    from public.user_roles
    where user_id = auth.uid()
      and role = 'Administrator'
  );
$$;

create or replace function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select exists (
    select 1
    from public.users
    where id = auth.uid()
      and account_status = 'active'
  );
$$;

create or replace function public.is_registered_user()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select exists (
    select 1
    from public.users
    where id = auth.uid()
      and account_status = 'active'
      and terms_accepted_at is not null
  );
$$;

create or replace function public.update_my_profile(
  p_full_name text,
  p_bio text,
  p_preferred_language text,
  p_reporting_privacy public.reporting_privacy,
  p_profile_picture text,
  p_roles public.platform_role[]
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null or not public.is_active_user() then
    raise exception 'An active authenticated account is required.'
      using errcode = '42501';
  end if;
  if char_length(btrim(coalesce(p_full_name, ''))) not between 2 and 100
    or (p_bio is not null and char_length(btrim(p_bio)) > 500)
    or p_preferred_language is null
    or p_preferred_language not in ('en', 'hi')
    or p_reporting_privacy is null
    or (p_profile_picture is not null and (
      char_length(p_profile_picture) > 512
      or p_profile_picture !~* (
        '^' || v_user_id::text
        || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.](jpg|jpeg|png|webp)$'
      )
    ))
  then
    raise exception 'Invalid profile data.';
  end if;
  if p_roles is null
    or cardinality(p_roles) not between 1 and 8
    or 'Administrator'::public.platform_role = any(p_roles)
    or exists (select 1 from unnest(p_roles) as requested(role) where role is null)
    or cardinality(p_roles) <> (
      select count(distinct role)::integer
      from unnest(p_roles) as requested(role)
    )
  then
    raise exception 'Invalid self-assigned roles.';
  end if;

  update public.users
  set full_name = btrim(p_full_name)
  where id = v_user_id;

  update public.user_profiles
  set bio = nullif(btrim(p_bio), ''),
      preferred_language = p_preferred_language,
      reporting_privacy = p_reporting_privacy,
      profile_picture = p_profile_picture
  where user_id = v_user_id;

  delete from public.user_roles
  where user_id = v_user_id
    and role <> 'Administrator';

  insert into public.user_roles (user_id, role)
  select v_user_id, requested.role
  from unnest(p_roles) as requested(role)
  on conflict (user_id, role) do nothing;
end;
$$;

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
begin
  if v_user_id is null or not public.is_active_user() then
    raise exception 'An active authenticated account is required.'
      using errcode = '42501';
  end if;
  if p_terms_accepted is distinct from true then
    raise exception 'Terms acceptance is required.';
  end if;

  perform public.update_my_profile(
    p_full_name,
    null,
    'en',
    p_reporting_privacy,
    null,
    p_roles
  );

  update public.users
  set terms_accepted_at = coalesce(terms_accepted_at, now())
  where id = v_user_id;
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

alter table public.users enable row level security;
alter table public.user_profiles enable row level security;
alter table public.user_roles enable row level security;
alter table public.clusters enable row level security;
alter table public.reports enable row level security;
alter table public.solutions enable row level security;

drop policy if exists users_read_own_or_admin on public.users;
create policy users_read_own_or_admin
on public.users for select to authenticated
using (
  auth.uid() = id
  or (public.is_administrator() and public.is_active_user())
);

drop policy if exists users_update_own on public.users;

drop policy if exists profiles_read_own_or_admin on public.user_profiles;
drop policy if exists profiles_read_own on public.user_profiles;
create policy profiles_read_own_or_admin
on public.user_profiles for select to authenticated
using (
  auth.uid() = user_id
  or (public.is_administrator() and public.is_active_user())
);

drop policy if exists profiles_insert_own on public.user_profiles;

drop policy if exists profiles_update_own on public.user_profiles;

drop policy if exists roles_read_own_or_admin on public.user_roles;
create policy roles_read_own_or_admin
on public.user_roles for select to authenticated
using (
  auth.uid() = user_id
  or (public.is_administrator() and public.is_active_user())
);

drop policy if exists roles_insert_own_non_admin on public.user_roles;
drop policy if exists roles_insert_prevent_admin_self on public.user_roles;

drop policy if exists roles_delete_own_non_admin on public.user_roles;

drop policy if exists clusters_read_public on public.clusters;
create policy clusters_read_public
on public.clusters for select to anon, authenticated
using (scope = 'public');

drop policy if exists reports_read_owner_or_admin on public.reports;
create policy reports_read_owner_or_admin
on public.reports for select to authenticated
using (
  (submitter_id = auth.uid() and public.is_active_user())
  or (public.is_administrator() and public.is_active_user())
);

drop policy if exists solutions_read_owner_or_admin on public.solutions;
create policy solutions_read_owner_or_admin
on public.solutions for select to authenticated
using (
  (proposed_by = auth.uid() and public.is_active_user())
  or (public.is_administrator() and public.is_active_user())
);

revoke all on public.users, public.user_profiles, public.user_roles,
  public.clusters, public.reports, public.solutions
  from public, anon, authenticated;

grant select on public.users, public.user_profiles, public.user_roles
  to authenticated;
grant select (
  id, scope, category, label, report_count, unique_contributor_count, status, created_at
) on public.clusters to anon, authenticated;
grant select on public.reports, public.solutions to authenticated;

revoke all on function public.set_updated_at() from public, anon, authenticated;
revoke all on function public.handle_new_auth_user() from public, anon, authenticated;
revoke all on function public.sync_auth_user_email() from public, anon, authenticated;
revoke all on function public.is_administrator() from public, anon, authenticated;
revoke all on function public.is_active_user() from public, anon, authenticated;
revoke all on function public.is_registered_user() from public, anon, authenticated;
revoke all on function public.update_my_profile(
  text, text, text, public.reporting_privacy, text, public.platform_role[]
) from public, anon, authenticated;
revoke all on function public.complete_my_registration(
  text, public.platform_role[], public.reporting_privacy, boolean
) from public, anon, authenticated;
revoke all on function public.admin_update_user(
  uuid, public.account_status, public.platform_role[]
) from public, anon, authenticated;
grant execute on function public.is_administrator() to authenticated;
grant execute on function public.is_active_user() to authenticated;
grant execute on function public.is_registered_user() to authenticated;
grant execute on function public.update_my_profile(
  text, text, text, public.reporting_privacy, text, public.platform_role[]
) to authenticated;
grant execute on function public.complete_my_registration(
  text, public.platform_role[], public.reporting_privacy, boolean
) to authenticated;
grant execute on function public.admin_update_user(
  uuid, public.account_status, public.platform_role[]
) to authenticated;

-- Disable obsolete legacy entry points if an earlier schema version installed them.
do $$
begin
  if to_regprocedure('public.rec_cluster_candidates(text,text)') is not null then
    execute 'revoke all on function public.rec_cluster_candidates(text, text) from public, anon, authenticated';
  end if;
  if to_regprocedure('public.rec_submit_report(jsonb,uuid,jsonb)') is not null then
    execute 'revoke all on function public.rec_submit_report(jsonb, uuid, jsonb) from public, anon, authenticated';
  end if;
  if to_regprocedure('public.rec_submit_report(jsonb,uuid)') is not null then
    execute 'revoke all on function public.rec_submit_report(jsonb, uuid) from public, anon, authenticated';
  end if;
end;
$$;

create or replace function public.rec_submit_report(p_report jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_scope text := p_report ->> 'scope';
  v_category text := p_report ->> 'category';
  v_location text := nullif(btrim(p_report ->> 'location_text'), '');
  v_lat double precision := nullif(p_report ->> 'lat', '')::double precision;
  v_lng double precision := nullif(p_report ->> 'lng', '')::double precision;
  v_tags text[];
  v_cluster_id uuid;
  v_cluster public.clusters%rowtype;
  v_report_count integer;
  v_contributor_count integer;
  v_tag_set text[];
  v_report_id uuid;
  v_reporter_privacy public.reporting_privacy;
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'An active, completed account is required.'
      using errcode = '42501';
  end if;

  if jsonb_typeof(p_report) is distinct from 'object' then
    raise exception 'A report object is required.';
  end if;
  if v_scope is null or v_scope not in ('public', 'personal', 'business') then
    raise exception 'Invalid report scope.';
  end if;
  if v_category is null then
    raise exception 'A report category is required.';
  end if;

  if (v_scope = 'public' and (v_location is null or v_category not in (
        'water', 'roads', 'electricity', 'sanitation', 'transport', 'safety'
      )))
    or (v_scope = 'personal' and v_category not in (
        'education', 'health', 'career', 'finance', 'accessibility', 'legal'
      ))
    or (v_scope = 'business' and v_category not in (
        'customers', 'marketing', 'operations', 'staffing', 'funding', 'compliance'
      ))
    or (v_scope <> 'public' and (
        p_report ->> 'location_text' is not null or v_lat is not null or v_lng is not null
      ))
    or ((v_lat is null) <> (v_lng is null))
    or (v_lat is not null and v_lat not between -90 and 90)
    or (v_lng is not null and v_lng not between -180 and 180)
  then
    raise exception 'Invalid report location or category.';
  end if;

  if char_length(btrim(coalesce(p_report ->> 'transcript', ''))) not between 5 and 6000
    or char_length(btrim(coalesce(p_report ->> 'title', ''))) not between 3 and 120
    or char_length(btrim(coalesce(p_report ->> 'summary', ''))) not between 10 and 800
    or coalesce((p_report ->> 'severity')::integer, 0) not between 1 and 5
    or char_length(btrim(coalesce(p_report ->> 'severity_reason', ''))) not between 3 and 300
    or char_length(btrim(coalesce(p_report ->> 'language', ''))) not between 2 and 40
    or p_report ->> 'visibility' not in ('private', 'community')
    or p_report ->> 'consent' is distinct from 'true'
  then
    raise exception 'Invalid report content, consent, or visibility.';
  end if;

  select array_agg(normalized.tag order by normalized.tag)
  into v_tags
  from (
    select distinct lower(btrim(tag)) as tag
    from jsonb_array_elements_text(coalesce(p_report -> 'tags', '[]'::jsonb)) as tags(tag)
  ) normalized
  where normalized.tag ~ '^[a-z0-9][a-z0-9_-]{0,30}$';

  if coalesce(cardinality(v_tags), 0) not between 3 and 6
    or jsonb_array_length(coalesce(p_report -> 'tags', '[]'::jsonb))
      <> coalesce(cardinality(v_tags), 0)
  then
    raise exception 'Invalid report tags.';
  end if;

  select reporting_privacy
  into v_reporter_privacy
  from public.user_profiles
  where user_id = v_user_id;
  v_reporter_privacy := coalesce(v_reporter_privacy, 'private');

  perform pg_advisory_xact_lock(hashtext(v_scope), hashtext(v_category));

  if v_scope = 'public' and v_lat is not null then
    select c.id into v_cluster_id
    from public.clusters c
    cross join lateral (
      select 2 * 6371::double precision * asin(sqrt(least(
        1::double precision,
        power(sin(radians(v_lat - c.centroid_lat) / 2), 2) +
        cos(radians(v_lat)) * cos(radians(c.centroid_lat)) *
        power(sin(radians(v_lng - c.centroid_lng) / 2), 2)
      ))) as distance_km
    ) distance
    where c.scope = v_scope
      and c.category = v_category
      and c.centroid_lat is not null
      and c.centroid_lng is not null
      and distance.distance_km <= 2
    order by distance.distance_km, c.created_at, c.id
    limit 1;
  elsif v_scope <> 'public' then
    select c.id into v_cluster_id
    from public.clusters c
    cross join lateral (
      select count(*)::integer as overlap
      from unnest(v_tags) report_tag(tag)
      where report_tag.tag = any(c.tag_set)
    ) matches
    where c.scope = v_scope
      and c.category = v_category
      and matches.overlap >= 2
    order by matches.overlap desc, c.created_at, c.id
    limit 1;
  end if;

  if v_cluster_id is null then
    insert into public.clusters (
      scope, category, label, centroid_lat, centroid_lng, tag_set
    )
    values (
      v_scope,
      v_category,
      case
        when v_scope = 'public' then v_location
        when v_scope = 'personal' then 'Personal · ' || initcap(v_category)
        else 'Business · ' || initcap(v_category)
      end,
      case when v_scope = 'public' then v_lat end,
      case when v_scope = 'public' then v_lng end,
      v_tags
    )
    returning id into v_cluster_id;
  else
    select * into v_cluster
    from public.clusters
    where id = v_cluster_id
    for update;

    if not found or v_cluster.scope <> v_scope or v_cluster.category <> v_category then
      raise exception 'The selected cluster is not valid for this report.';
    end if;

    if exists (
      select 1 from public.reports r
      where r.cluster_id = v_cluster_id
        and r.submitter_id = v_user_id
    ) then
      return jsonb_build_object(
        'cluster_id', v_cluster.id,
        'already_reported', true,
        'report_count', v_cluster.report_count,
        'unique_contributor_count', v_cluster.unique_contributor_count
      );
    end if;
  end if;

  insert into public.reports (
    contributor_id, submitter_id, reporter_privacy, scope, transcript,
    title, summary, category, severity, severity_reason, location_text,
    lat, lng, responsible_party, language, tags, tag_set, visibility,
    consent, cluster_id
  )
  values (
    gen_random_uuid(), v_user_id, v_reporter_privacy, v_scope,
    btrim(p_report ->> 'transcript'), btrim(p_report ->> 'title'),
    btrim(p_report ->> 'summary'), v_category,
    (p_report ->> 'severity')::integer,
    btrim(p_report ->> 'severity_reason'), v_location, v_lat, v_lng,
    nullif(btrim(p_report ->> 'responsible_party'), ''),
    btrim(p_report ->> 'language'), v_tags, v_tags,
    p_report ->> 'visibility', true, v_cluster_id
  )
  returning id into v_report_id;

  select count(*),
    count(distinct coalesce(r.submitter_id::text, r.contributor_id::text))
  into v_report_count, v_contributor_count
  from public.reports r
  where r.cluster_id = v_cluster_id;

  select coalesce(array_agg(distinct tag order by tag), '{}'::text[])
  into v_tag_set
  from public.reports r
  cross join lateral unnest(r.tags) as report_tags(tag)
  where r.cluster_id = v_cluster_id;

  update public.clusters c
  set report_count = v_report_count,
      unique_contributor_count = v_contributor_count,
      tag_set = v_tag_set,
      centroid_lat = case when v_scope = 'public' then (
        select avg(r.lat) from public.reports r
        where r.cluster_id = v_cluster_id and r.lat is not null
      ) else c.centroid_lat end,
      centroid_lng = case when v_scope = 'public' then (
        select avg(r.lng) from public.reports r
        where r.cluster_id = v_cluster_id and r.lng is not null
      ) else c.centroid_lng end
  where c.id = v_cluster_id;

  return jsonb_build_object(
    'cluster_id', v_cluster_id,
    'already_reported', false,
    'report_count', v_report_count,
    'unique_contributor_count', v_contributor_count,
    'report_id', v_report_id
  );
end;
$$;

create or replace function public.rec_get_cluster(p_cluster_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select jsonb_build_object(
    'cluster', jsonb_build_object(
      'id', c.id,
      'scope', c.scope,
      'category', c.category,
      'label', case
        when c.scope = 'public' then coalesce((
          select r.location_text
          from public.reports r
          where r.cluster_id = c.id and r.visibility = 'community'
          order by r.created_at asc
          limit 1
        ), '')
        else c.label
      end,
      'centroid_lat', null,
      'centroid_lng', null,
      'report_count', case
        when c.scope = 'public' then c.report_count
        else (
          select count(*)::integer
          from public.reports own_report
          where own_report.cluster_id = c.id
            and own_report.submitter_id = auth.uid()
        )
      end,
      'unique_contributor_count', case
        when c.scope = 'public' then c.unique_contributor_count
        else 1
      end,
      'created_at', c.created_at
    ),
    'reports', coalesce(
      jsonb_agg(
        jsonb_build_object(
          'summary', r.summary,
          'location_text', case when c.scope = 'public' then r.location_text else null end,
          'created_at', r.created_at
        )
        order by r.created_at desc
      ) filter (where r.id is not null),
      '[]'::jsonb
    )
  )
  from public.clusters c
  left join public.reports r
    on r.cluster_id = c.id
    and r.visibility = 'community'
    and (c.scope = 'public' or r.submitter_id = auth.uid())
  where c.id = p_cluster_id
    and (
      c.scope = 'public'
      or (
        public.is_active_user()
        and exists (
          select 1
          from public.reports own_report
          where own_report.cluster_id = c.id
            and own_report.submitter_id = auth.uid()
        )
      )
    )
  group by c.id;
$$;

create or replace function public.rec_submit_solution(p_solution jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_cluster_status text;
  v_cluster_scope text;
  v_solution public.solutions%rowtype;
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'An active, completed account is required.'
      using errcode = '42501';
  end if;
  if jsonb_typeof(p_solution) is distinct from 'object' then
    raise exception 'A solution object is required.';
  end if;

  select status, scope into v_cluster_status, v_cluster_scope
  from public.clusters
  where id = (p_solution ->> 'cluster_id')::uuid;
  if not found or v_cluster_status <> 'open' then
    raise exception 'An open problem cluster is required.';
  end if;
  if v_cluster_scope <> 'public' and not exists (
    select 1
    from public.reports
    where cluster_id = (p_solution ->> 'cluster_id')::uuid
      and submitter_id = v_user_id
  ) then
    raise exception 'You are not authorized to propose a solution for this cluster.'
      using errcode = '42501';
  end if;

  insert into public.solutions (
    cluster_id, proposed_by, expertise, approach, resources, timeline, impact,
    status, stage
  )
  values (
    (p_solution ->> 'cluster_id')::uuid,
    v_user_id,
    btrim(p_solution ->> 'expertise'),
    btrim(p_solution ->> 'approach'),
    btrim(p_solution ->> 'resources'),
    btrim(p_solution ->> 'timeline'),
    btrim(p_solution ->> 'impact'),
    'proposed',
    'discovered'
  )
  returning * into v_solution;

  return jsonb_build_object(
    'id', v_solution.id,
    'status', v_solution.status,
    'stage', v_solution.stage
  );
end;
$$;

revoke all on function public.rec_submit_report(jsonb) from public, anon, authenticated;
revoke all on function public.rec_get_cluster(uuid) from public, anon, authenticated;
revoke all on function public.rec_submit_solution(jsonb) from public, anon, authenticated;
grant execute on function public.rec_get_cluster(uuid) to anon, authenticated;
grant execute on function public.rec_submit_report(jsonb) to authenticated;
grant execute on function public.rec_submit_solution(jsonb) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'profile-pictures',
  'profile-pictures',
  true,
  2097152,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists profile_pictures_public_read on storage.objects;
create policy profile_pictures_public_read
on storage.objects for select to anon, authenticated
using (bucket_id = 'profile-pictures');

drop policy if exists profile_pictures_owner_insert on storage.objects;
create policy profile_pictures_owner_insert
on storage.objects for insert to authenticated
with check (
  bucket_id = 'profile-pictures'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and public.is_active_user()
);

drop policy if exists profile_pictures_owner_update on storage.objects;
create policy profile_pictures_owner_update
on storage.objects for update to authenticated
using (
  bucket_id = 'profile-pictures'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and public.is_active_user()
)
with check (
  bucket_id = 'profile-pictures'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and public.is_active_user()
);

drop policy if exists profile_pictures_owner_delete on storage.objects;
create policy profile_pictures_owner_delete
on storage.objects for delete to authenticated
using (
  bucket_id = 'profile-pictures'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and public.is_active_user()
);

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
  unique_contributor_count integer not null default 0 check (unique_contributor_count >= 0),
  status text not null default 'open' check (status in ('open', 'closed')),
  created_at timestamptz not null default now(),
  check ((centroid_lat is null) = (centroid_lng is null)),
  check (centroid_lat is null or centroid_lat between -90 and 90),
  check (centroid_lng is null or centroid_lng between -180 and 180)
);

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  contributor_id uuid not null,
  scope text not null check (scope in ('public', 'personal', 'business')),
  transcript text not null check (char_length(btrim(transcript)) between 5 and 6000),
  title text not null check (char_length(btrim(title)) between 3 and 120),
  summary text not null check (char_length(btrim(summary)) between 10 and 800),
  category text not null,
  severity integer not null check (severity between 1 and 5),
  severity_reason text not null,
  location_text text,
  lat double precision,
  lng double precision,
  responsible_party text,
  language text not null,
  tags text[] not null check (cardinality(tags) between 3 and 6),
  tag_set text[] not null default '{}',
  visibility text not null check (visibility in ('private', 'community')),
  consent boolean not null check (consent),
  cluster_id uuid references public.clusters(id),
  created_at timestamptz not null default now(),
  check (
    (scope = 'public' and category in ('water', 'roads', 'electricity', 'sanitation', 'transport', 'safety')
      and location_text is not null and char_length(btrim(location_text)) > 0)
    or
    (scope = 'personal' and category in ('education', 'health', 'career', 'finance', 'accessibility', 'legal')
      and location_text is null and lat is null and lng is null)
    or
    (scope = 'business' and category in ('customers', 'marketing', 'operations', 'staffing', 'funding', 'compliance')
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
  expertise text not null check (char_length(btrim(expertise)) between 2 and 300),
  approach text not null check (char_length(btrim(approach)) between 5 and 2000),
  resources text not null check (char_length(btrim(resources)) between 2 and 1000),
  timeline text not null check (char_length(btrim(timeline)) between 2 and 200),
  impact text not null check (char_length(btrim(impact)) between 5 and 1000),
  status text not null default 'proposed',
  stage text not null default 'discovered',
  created_at timestamptz not null default now()
);

create index if not exists reports_cluster_created_idx
  on public.reports (cluster_id, created_at desc);
create index if not exists clusters_scope_category_idx
  on public.clusters (scope, category, created_at);

alter table public.clusters enable row level security;
alter table public.reports enable row level security;
alter table public.solutions enable row level security;

revoke all on public.clusters, public.reports, public.solutions
  from anon, authenticated;

drop function if exists public.rec_cluster_candidates(text, text);
drop function if exists public.rec_submit_report(jsonb, uuid, jsonb);
drop function if exists public.rec_submit_report(jsonb, uuid);

create or replace function public.rec_submit_report(
  p_report jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_scope text := p_report ->> 'scope';
  v_category text := p_report ->> 'category';
  v_contributor uuid := (p_report ->> 'contributor_id')::uuid;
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
begin
  if v_scope is null or v_scope not in ('public', 'personal', 'business') then
    raise exception 'Invalid report scope.';
  end if;
  if v_category is null or v_contributor is null then
    raise exception 'Missing report category or contributor.';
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

  select array_agg(value order by value)
  into v_tags
  from (
    select distinct lower(btrim(tag)) as value
    from jsonb_array_elements_text(p_report -> 'tags') as tags(tag)
  ) normalized_tags;

  if coalesce(cardinality(v_tags), 0) not between 3 and 6 then
    raise exception 'Invalid report tags.';
  end if;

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
      where r.cluster_id = v_cluster_id and r.contributor_id = v_contributor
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
    contributor_id, scope, transcript, title, summary, category, severity,
    severity_reason, location_text, lat, lng, responsible_party, language,
    tags, tag_set, visibility, consent, cluster_id
  )
  values (
    v_contributor, v_scope, btrim(p_report ->> 'transcript'),
    btrim(p_report ->> 'title'), btrim(p_report ->> 'summary'), v_category,
    (p_report ->> 'severity')::integer,
    btrim(p_report ->> 'severity_reason'), v_location, v_lat, v_lng,
    nullif(btrim(p_report ->> 'responsible_party'), ''),
    btrim(p_report ->> 'language'), v_tags, v_tags,
    p_report ->> 'visibility', (p_report ->> 'consent')::boolean, v_cluster_id
  )
  returning id into v_report_id;

  select count(*), count(distinct contributor_id)
  into v_report_count, v_contributor_count
  from public.reports
  where cluster_id = v_cluster_id;

  select coalesce(array_agg(distinct tag order by tag), '{}')
  into v_tag_set
  from public.reports r
  cross join lateral unnest(r.tags) as report_tags(tag)
  where r.cluster_id = v_cluster_id;

  if v_scope = 'public' then
    update public.clusters c
    set report_count = v_report_count,
        unique_contributor_count = v_contributor_count,
        tag_set = v_tag_set,
        centroid_lat = (
          select avg(r.lat) from public.reports r
          where r.cluster_id = v_cluster_id and r.lat is not null
        ),
        centroid_lng = (
          select avg(r.lng) from public.reports r
          where r.cluster_id = v_cluster_id and r.lng is not null
        )
    where c.id = v_cluster_id;
  else
    update public.clusters c
    set report_count = v_report_count,
        unique_contributor_count = v_contributor_count,
        tag_set = v_tag_set
    where c.id = v_cluster_id;
  end if;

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
set search_path = public, pg_temp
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
      'report_count', c.report_count,
      'unique_contributor_count', c.unique_contributor_count,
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
    on r.cluster_id = c.id and r.visibility = 'community'
  where c.id = p_cluster_id
  group by c.id;
$$;

create or replace function public.rec_submit_solution(p_solution jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_solution public.solutions%rowtype;
begin
  insert into public.solutions (
    cluster_id, expertise, approach, resources, timeline, impact,
    status, stage
  )
  values (
    (p_solution ->> 'cluster_id')::uuid,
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

revoke all on function public.rec_submit_report(jsonb) from public;
revoke all on function public.rec_get_cluster(uuid) from public;
revoke all on function public.rec_submit_solution(jsonb) from public;

grant execute on function public.rec_submit_report(jsonb) to anon, authenticated;
grant execute on function public.rec_get_cluster(uuid) to anon, authenticated;
grant execute on function public.rec_submit_solution(jsonb) to anon, authenticated;

-- Engine 01: User Identity and Access

create type if not exists public.account_status as enum (
  'active',
  'suspended',
  'disabled'
);

create type if not exists public.reporting_privacy as enum (
  'public',
  'private',
  'anonymous'
);

create type if not exists public.platform_role as enum (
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

create table if not exists public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null check (char_length(btrim(full_name)) between 2 and 100),
  account_status public.account_status not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.users(id) on delete cascade,
  profile_picture text,
  preferred_language text not null default 'en' check (preferred_language in ('en', 'hi')),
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

create index if not exists user_roles_user_idx on public.user_roles (user_id);
create index if not exists users_status_idx on public.users (account_status);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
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

create or replace function public.is_administrator()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_roles
    where user_id = auth.uid()
      and role = 'Administrator'
  );
$$;

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_full_name text := coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''), split_part(new.email, '@', 1));
begin
  insert into public.users (id, email, full_name)
  values (new.id, new.email, v_full_name)
  on conflict (id) do update set
    email = excluded.email,
    full_name = excluded.full_name,
    updated_at = now();

  insert into public.user_profiles (user_id)
  values (new.id)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_auth_user();

alter table public.users enable row level security;
alter table public.user_profiles enable row level security;
alter table public.user_roles enable row level security;

drop policy if exists "users_read_own_or_admin" on public.users;
create policy "users_read_own_or_admin"
on public.users for select
using (auth.uid() = id or public.is_administrator());

drop policy if exists "users_update_own" on public.users;
create policy "users_update_own"
on public.users for update
using (auth.uid() = id)
with check (auth.uid() = id);

drop policy if exists "profiles_read_own" on public.user_profiles;
create policy "profiles_read_own"
on public.user_profiles for select
using (auth.uid() = user_id or public.is_administrator());

drop policy if exists "profiles_insert_own" on public.user_profiles;
create policy "profiles_insert_own"
on public.user_profiles for insert
with check (auth.uid() = user_id);

drop policy if exists "profiles_update_own" on public.user_profiles;
create policy "profiles_update_own"
on public.user_profiles for update
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "roles_read_own_or_admin" on public.user_roles;
create policy "roles_read_own_or_admin"
on public.user_roles for select
using (auth.uid() = user_id or public.is_administrator());

drop policy if exists "roles_insert_prevent_admin_self" on public.user_roles;
create policy "roles_insert_prevent_admin_self"
on public.user_roles for insert
with check (
  auth.uid() = user_id
  and role <> 'Administrator'
);

drop policy if exists "roles_delete_own_non_admin" on public.user_roles;
create policy "roles_delete_own_non_admin"
on public.user_roles for delete
using (
  auth.uid() = user_id
  and role <> 'Administrator'
);

insert into storage.buckets (id, name, public)
values ('profile-pictures', 'profile-pictures', true)
on conflict (id) do update set public = true;

drop policy if exists "profile_pictures_public_read" on storage.objects;
create policy "profile_pictures_public_read"
on storage.objects for select
using (bucket_id = 'profile-pictures');

drop policy if exists "profile_pictures_owner_insert" on storage.objects;
create policy "profile_pictures_owner_insert"
on storage.objects for insert
with check (
  bucket_id = 'profile-pictures'
  and (storage.foldername(name))[1] = auth.uid()::text
);

drop policy if exists "profile_pictures_owner_update" on storage.objects;
create policy "profile_pictures_owner_update"
on storage.objects for update
using (
  bucket_id = 'profile-pictures'
  and (storage.foldername(name))[1] = auth.uid()::text
)
with check (
  bucket_id = 'profile-pictures'
  and (storage.foldername(name))[1] = auth.uid()::text
);

drop policy if exists "profile_pictures_owner_delete" on storage.objects;
create policy "profile_pictures_owner_delete"
on storage.objects for delete
using (
  bucket_id = 'profile-pictures'
  and (storage.foldername(name))[1] = auth.uid()::text
);

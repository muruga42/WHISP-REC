begin;

alter table public.reports
  add column if not exists subcategory text,
  add column if not exists required_skills text[] not null default '{}',
  add column if not exists industry text,
  add column if not exists problem_status text not null default 'INSUFFICIENT_INFORMATION',
  add column if not exists missing_information jsonb not null default '[]'::jsonb,
  add column if not exists occurrence_at timestamptz;

alter table public.reports
  drop constraint if exists reports_problem_status_check;
alter table public.reports
  add constraint reports_problem_status_check
  check (problem_status in (
    'EXISTING_SOLUTION_IDENTIFIED',
    'ACTIONABLE',
    'RESEARCH_NEEDED',
    'INSUFFICIENT_INFORMATION',
    'NO_KNOWN_SOLUTION_IDENTIFIED'
  ));

alter table public.solutions
  add column if not exists implementation_notes text,
  add column if not exists implementation_evidence jsonb not null default '[]'::jsonb,
  add column if not exists provider_type text,
  add column if not exists organization_id uuid references public.organizations(id) on delete set null;

alter table public.solutions
  drop constraint if exists solutions_status_allowed;
alter table public.solutions
  add constraint solutions_status_allowed
  check (status in (
    'proposed', 'under_review', 'verified', 'approved',
    'in_progress', 'implementation_submitted', 'completed',
    'rejected', 'needs_revision', 'withdrawn', 'accepted'
  ));

create table if not exists public.provider_authorizations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  user_id uuid references public.users(id) on delete cascade,
  provider_role text not null check (provider_role in (
    'COMMUNITY_CONTRIBUTOR', 'SPECIALIST', 'RESEARCHER',
    'VERIFIED_NGO', 'VERIFIED_GOVERNMENT_ORGANIZATION'
  )),
  scopes text[] not null default '{}',
  categories text[] not null default '{}',
  skills text[] not null default '{}',
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'revoked')),
  approved_by uuid references public.users(id) on delete set null,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (organization_id is not null) <> (user_id is not null)
  )
);

alter table public.provider_authorizations enable row level security;

revoke all on public.provider_authorizations
  from public, anon, authenticated;
grant select on public.provider_authorizations to authenticated;

create table if not exists public.solution_status_history (
  id uuid primary key default gen_random_uuid(),
  solution_id uuid not null references public.solutions(id) on delete cascade,
  from_status text,
  to_status text not null,
  changed_by uuid references public.users(id) on delete set null,
  note text,
  created_at timestamptz not null default now()
);

alter table public.solution_status_history enable row level security;
revoke all on public.solution_status_history
  from public, anon, authenticated;
grant select on public.solution_status_history to authenticated;

create or replace function public.rec_submit_provider_authorization(
  p_provider_role text,
  p_organization_id uuid,
  p_scopes text[],
  p_categories text[],
  p_skills text[]
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_authorization_id uuid;
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'A registered account is required.' using errcode = '42501';
  end if;
  if p_provider_role not in (
    'COMMUNITY_CONTRIBUTOR', 'SPECIALIST', 'RESEARCHER',
    'VERIFIED_NGO', 'VERIFIED_GOVERNMENT_ORGANIZATION'
  ) then
    raise exception 'Invalid provider role.' using errcode = '22023';
  end if;
  if p_organization_id is not null then
    if not exists (
      select 1 from public.organizations o
      join public.organization_memberships m on m.organization_id = o.id
      where o.id = p_organization_id
        and m.user_id = v_user_id
        and m.member_role in ('owner', 'admin')
    ) then
      raise exception 'Organization membership is required.' using errcode = '42501';
    end if;
  end if;
  insert into public.provider_authorizations (
    organization_id, user_id, provider_role, scopes, categories, skills
  )
  values (
    p_organization_id,
    case when p_organization_id is null then v_user_id else null end,
    p_provider_role, coalesce(p_scopes, '{}'), coalesce(p_categories, '{}'),
    coalesce(p_skills, '{}')
  )
  returning id into v_authorization_id;
  return v_authorization_id;
end;
$$;

create or replace function public.rec_review_provider_authorization(
  p_authorization_id uuid,
  p_decision text,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_authorization public.provider_authorizations%rowtype;
begin
  if auth.uid() is null or not public.is_administrator() or not public.is_active_user() then
    raise exception 'Administrator access is required.' using errcode = '42501';
  end if;
  if p_decision not in ('approved', 'rejected', 'revoked') then
    raise exception 'Invalid provider authorization decision.' using errcode = '22023';
  end if;
  select * into v_authorization
  from public.provider_authorizations
  where id = p_authorization_id
  for update;
  if not found then
    raise exception 'Provider authorization was not found.' using errcode = 'P0002';
  end if;
  update public.provider_authorizations
  set status = p_decision,
      approved_by = auth.uid(),
      approved_at = now(),
      updated_at = now()
  where id = p_authorization_id;
  return jsonb_build_object(
    'authorization_id', p_authorization_id,
    'status', p_decision,
    'note', p_note
  );
end;
$$;

create or replace function public.rec_get_accessible_report(p_report_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_report jsonb;
begin
  select jsonb_build_object(
    'report_id', r.id,
    'user_id', case when r.submitter_id = auth.uid() then r.submitter_id else null end,
    'scope', r.scope,
    'title', r.title,
    'summary', r.summary,
    'category', r.category,
    'subcategory', r.subcategory,
    'required_skills', r.required_skills,
    'industry', r.industry,
    'problem_status', r.problem_status,
    'missing_information', r.missing_information,
    'occurrence_at', r.occurrence_at,
    'severity', r.severity,
    'severity_reason', r.severity_reason,
    'location_text', r.location_text,
    'responsible_party', r.responsible_party,
    'language', r.language,
    'original_language_code', r.original_language_code,
    'target_language_code', r.target_language_code,
    'report_language_code', r.report_language_code,
    'transcript', r.transcript,
    'source_transcript', r.source_transcript,
    'translated_transcript', r.translated_transcript,
    'report_language_transcript', r.report_language_transcript,
    'affected_people', r.affected_people,
    'required_solution', r.required_solution,
    'evidence_files', r.evidence_files,
    'status', r.status,
    'created_at', r.created_at
  )
  into v_report
  from public.reports r
  where r.id = p_report_id
    and (
      (r.visibility = 'community' and r.consent is true)
      or (
        auth.uid() is not null
        and r.submitter_id = auth.uid()
        and public.is_active_user()
      )
    );
  return v_report;
end;
$$;

create or replace function public.rec_list_public_reports(
  p_query text default null,
  p_category text default null,
  p_location text default null,
  p_language text default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_reports jsonb;
  v_total integer;
begin
  if p_limit not between 1 and 50 or p_offset < 0
    or (p_language is not null and p_language not in (
      'en-IN', 'ta-IN', 'hi-IN', 'te-IN', 'ml-IN', 'kn-IN', 'bn-IN',
      'mr-IN', 'gu-IN', 'pa-IN', 'od-IN', 'as-IN', 'ur-IN', 'ne-IN',
      'kok-IN', 'ks-IN', 'sd-IN', 'sa-IN', 'sat-IN', 'mni-IN',
      'brx-IN', 'mai-IN', 'doi-IN'
    ))
  then
    raise exception 'Invalid report filters.' using errcode = '22023';
  end if;

  select count(*)::integer into v_total
  from public.reports r
  where r.scope = 'public'
    and r.visibility = 'community'
    and r.consent is true
    and (p_query is null or r.title ilike '%' || p_query || '%' or r.summary ilike '%' || p_query || '%')
    and (p_category is null or r.category = p_category)
    and (p_location is null or coalesce(r.location_text, '') ilike '%' || p_location || '%')
    and (p_language is null or r.original_language_code = p_language
      or r.target_language_code = p_language or r.report_language_code = p_language);

  select coalesce(jsonb_agg(to_jsonb(page_row) order by page_row.created_at desc), '[]'::jsonb)
  into v_reports
  from (
    select r.id as report_id, r.scope, r.title, r.summary, r.category,
      r.subcategory, r.required_skills, r.industry, r.problem_status,
      r.missing_information, r.occurrence_at, r.severity, r.location_text,
      r.language, r.original_language_code, r.target_language_code,
      r.report_language_code, r.transcript, r.source_transcript,
      r.translated_transcript, r.report_language_transcript,
      r.affected_people, r.required_solution, r.evidence_files,
      r.status, r.created_at
    from public.reports r
    where r.scope = 'public'
      and r.visibility = 'community'
      and r.consent is true
      and (p_query is null or r.title ilike '%' || p_query || '%' or r.summary ilike '%' || p_query || '%')
      and (p_category is null or r.category = p_category)
      and (p_location is null or coalesce(r.location_text, '') ilike '%' || p_location || '%')
      and (p_language is null or r.original_language_code = p_language
        or r.target_language_code = p_language or r.report_language_code = p_language)
    order by r.created_at desc, r.id
    limit p_limit offset p_offset
  ) page_row;

  return jsonb_build_object('reports', v_reports, 'total', v_total);
end;
$$;

create or replace function public.rec_list_provider_matches(p_report_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_report public.reports%rowtype;
  v_matches jsonb;
begin
  select * into v_report
  from public.reports
  where id = p_report_id
    and (
      (visibility = 'community' and consent is true)
      or (submitter_id = auth.uid() and public.is_active_user())
    );
  if not found then
    raise exception 'The report is not accessible.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(to_jsonb(match_row) order by match_row.match_reasons desc), '[]'::jsonb)
  into v_matches
  from (
    select pa.id as authorization_id,
      pa.provider_role,
      pa.organization_id,
      pa.user_id,
      pa.scopes,
      pa.categories,
      pa.skills,
      (
        (case when cardinality(pa.categories) = 0 or v_report.category = any(pa.categories) then 1 else 0 end)
        + (case when cardinality(pa.scopes) = 0 or v_report.scope = any(pa.scopes) then 1 else 0 end)
        + (
          select count(*)::integer
          from unnest(v_report.required_skills) required_skill
          where required_skill = any(pa.skills)
        )
      )::integer as match_reasons
    from public.provider_authorizations pa
    left join public.organizations o
      on o.id = pa.organization_id
    where pa.status = 'approved'
      and (cardinality(pa.scopes) = 0 or v_report.scope = any(pa.scopes))
      and (cardinality(pa.categories) = 0 or v_report.category = any(pa.categories))
      and (
        v_report.scope <> 'public'
        or pa.provider_role in ('VERIFIED_NGO', 'VERIFIED_GOVERNMENT_ORGANIZATION')
      )
      and (
        v_report.scope <> 'public'
        or o.verification_status = 'verified'
      )
  ) match_row;

  return jsonb_build_object('matches', v_matches);
end;
$$;

grant execute on function public.rec_list_provider_matches(uuid)
  to authenticated;
revoke all on function public.rec_list_provider_matches(uuid)
  from public, anon;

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
    select 1
    from public.reports r
    where r.id = p_report_id
      and (
        (r.visibility = 'community' and r.consent is true)
        or (
          auth.uid() is not null
          and r.submitter_id = auth.uid()
          and public.is_active_user()
        )
      )
  ) then
    raise exception 'The report is not accessible.' using errcode = '42501';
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
    'updated_at', s.updated_at,
    'can_manage_attachments',
      auth.uid() is not null
      and auth.uid() in (s.proposed_by, r.submitter_id)
      and public.is_registered_user(),
    'can_accept',
      auth.uid() = r.submitter_id
      and s.status in ('proposed', 'under_review')
      and public.is_registered_user(),
    'can_progress',
      auth.uid() = s.proposed_by
      and s.status in ('accepted', 'approved', 'in_progress')
      and public.is_registered_user(),
    'contributor_profile',
      case
        when s.proposed_by is null then null
        else jsonb_build_object(
          'user_id',
            case when profile.reporting_privacy = 'public'
              then contributor.id::text else null end,
          'display_name',
            case when profile.reporting_privacy = 'public'
              then contributor.full_name else null end,
          'bio',
            case when profile.reporting_privacy = 'public'
              then profile.bio else null end,
          'profile_picture_path',
            case when profile.reporting_privacy = 'public'
              then profile.profile_picture else null end
        )
      end
  ) order by s.created_at desc), '[]'::jsonb)
  into v_solutions
  from public.solutions s
  join public.reports r on r.id = s.report_id
  left join public.users contributor on contributor.id = s.proposed_by
  left join public.user_profiles profile on profile.user_id = s.proposed_by
  where s.report_id = p_report_id;

  return jsonb_build_object('solutions', v_solutions);
end;
$$;

revoke all on function public.rec_list_report_solutions(uuid)
  from public, anon, authenticated;
grant execute on function public.rec_list_report_solutions(uuid)
  to anon, authenticated;

create or replace function public.rec_list_provider_authorizations()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  if auth.uid() is null or not public.is_administrator() or not public.is_active_user() then
    raise exception 'Administrator access is required.' using errcode = '42501';
  end if;
  return coalesce(
    (
      select jsonb_agg(
        jsonb_build_object(
          'authorization_id', pa.id,
          'organization_id', pa.organization_id,
          'user_id', pa.user_id,
          'provider_role', pa.provider_role,
          'scopes', pa.scopes,
          'categories', pa.categories,
          'skills', pa.skills,
          'status', pa.status,
          'approved_at', pa.approved_at,
          'created_at', pa.created_at
        )
        order by pa.created_at desc
      )
      from public.provider_authorizations pa
    ),
    '[]'::jsonb
  );
end;
$$;

grant execute on function public.rec_list_provider_authorizations()
  to authenticated;
revoke all on function public.rec_list_provider_authorizations()
  from public, anon;

grant execute on function public.rec_submit_provider_authorization(text,uuid,text[],text[],text[])
  to authenticated;
revoke all on function public.rec_submit_provider_authorization(text,uuid,text[],text[],text[])
  from public, anon;
grant execute on function public.rec_review_provider_authorization(uuid,text,text)
  to authenticated;
revoke all on function public.rec_review_provider_authorization(uuid,text,text)
  from public, anon;

drop policy if exists provider_authorizations_read_own_or_admin
  on public.provider_authorizations;
create policy provider_authorizations_read_own_or_admin
on public.provider_authorizations for select to authenticated
using (
  (user_id = auth.uid())
  or exists (
    select 1 from public.organization_memberships m
    where m.organization_id = provider_authorizations.organization_id
      and m.user_id = auth.uid()
  )
  or public.is_administrator()
);

drop policy if exists solution_status_history_read_participants
  on public.solution_status_history;
create policy solution_status_history_read_participants
on public.solution_status_history for select to authenticated
using (
  exists (
    select 1
    from public.solutions s
    join public.reports r on r.id = s.report_id
    where s.id = solution_status_history.solution_id
      and (r.submitter_id = auth.uid() or s.proposed_by = auth.uid())
  )
);

revoke all on function public.rec_list_public_reports(text,text,text,text,integer,integer)
  from public;
grant execute on function public.rec_list_public_reports(text,text,text,text,integer,integer)
  to anon, authenticated;

create or replace function public.rec_submit_multilingual_report(p_report jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_result jsonb;
  v_report_id uuid;
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'An active, completed account is required.'
      using errcode = '42501';
  end if;
  v_result := public.rec_submit_report(p_report);
  v_report_id := nullif(v_result ->> 'report_id', '')::uuid;
  if v_report_id is not null then
    update public.reports
    set original_language_code = p_report ->> 'original_language_code',
        target_language_code = p_report ->> 'target_language_code',
        report_language_code = p_report ->> 'report_language_code',
        source_transcript = btrim(p_report ->> 'source_transcript'),
        translated_transcript = btrim(p_report ->> 'translated_transcript'),
        report_language_transcript = btrim(p_report ->> 'report_language_transcript'),
        affected_people = nullif(btrim(p_report ->> 'affected_people'), ''),
        required_solution = nullif(btrim(p_report ->> 'required_solution'), ''),
        evidence_files = coalesce(p_report -> 'evidence_files', '[]'::jsonb),
        subcategory = nullif(btrim(p_report ->> 'subcategory'), ''),
        required_skills = coalesce(
          array(select jsonb_array_elements_text(coalesce(p_report -> 'required_skills', '[]'::jsonb))),
          '{}'
        ),
        industry = nullif(btrim(p_report ->> 'industry'), ''),
        problem_status = coalesce(
          nullif(p_report ->> 'problem_status', ''),
          'INSUFFICIENT_INFORMATION'
        ),
        missing_information = coalesce(p_report -> 'missing_information', '[]'::jsonb),
        occurrence_at = case
          when p_report ->> 'occurrence_at' is null then null
          else (p_report ->> 'occurrence_at')::timestamptz
          end
    where id = v_report_id and submitter_id = v_user_id;
  end if;
  return v_result;
end;
$$;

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
 v_organization_id uuid;
 v_solution public.solutions%rowtype;
begin
 if v_user_id is null or not public.is_registered_user() then
   raise exception 'An active registered account is required.'
     using errcode = '42501';
 end if;
 select * into v_report
 from public.reports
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

 v_organization_id := nullif(p_solution ->> 'organization_id', '')::uuid;
 if v_report.scope = 'public' then
   if v_organization_id is null
     or not exists (
       select 1
       from public.provider_authorizations pa
       join public.organization_memberships om
         on om.organization_id = pa.organization_id
       join public.organizations o
         on o.id = pa.organization_id
       where pa.organization_id = v_organization_id
         and pa.status = 'approved'
         and pa.provider_role in (
           'VERIFIED_NGO', 'VERIFIED_GOVERNMENT_ORGANIZATION'
         )
         and om.user_id = v_user_id
         and om.member_role in ('owner', 'admin')
         and o.verification_status = 'verified'
         and (
           cardinality(pa.scopes) = 0
           or v_report.scope = any(pa.scopes)
         )
         and (
           cardinality(pa.categories) = 0
           or v_report.category = any(pa.categories)
         )
     )
   then
     raise exception 'A verified public-service provider is required.'
       using errcode = '42501';
   end if;
 end if;

 insert into public.solutions (
   cluster_id, report_id, proposed_by, organization_id,
   expertise, approach, resources, timeline, impact,
   status, stage, provider_type
 )
 values (
   v_report.cluster_id, p_report_id, v_user_id, v_organization_id,
   btrim(p_solution ->> 'expertise'), btrim(p_solution ->> 'approach'),
   btrim(p_solution ->> 'resources'), btrim(p_solution ->> 'timeline'),
   btrim(p_solution ->> 'impact'), 'proposed', 'proposed',
   case when v_organization_id is not null then 'organization' else 'community' end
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
  v_report public.reports%rowtype;
  v_is_admin boolean := public.is_administrator();
  v_old_status text;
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
  v_old_status := v_solution.status;
  select r.* into v_report
  from public.reports r
  where r.id = v_solution.report_id;

  if p_status not in (
    'under_review','verified','approved','rejected','needs_revision',
    'withdrawn','accepted','in_progress','implementation_submitted','completed'
  ) then
    raise exception 'Invalid solution status.' using errcode = '22023';
  end if;

  if v_user_id = v_report.submitter_id
    and v_solution.status = 'proposed'
    and p_status in ('under_review','accepted','rejected','needs_revision','withdrawn')
  then
    null;
  elsif v_is_admin
    and v_solution.status in ('under_review','approved','implementation_submitted')
    and p_status in ('verified','approved','rejected','needs_revision','completed')
  then
    null;
  elsif v_user_id = v_solution.proposed_by
    and v_solution.status in ('accepted','approved')
    and p_status = 'in_progress'
  then
    null;
  elsif v_user_id = v_solution.proposed_by
    and v_solution.status = 'in_progress'
    and p_status in ('implementation_submitted','needs_revision','withdrawn')
  then
    null;
  elsif v_user_id = v_solution.proposed_by
    and v_solution.status = 'implementation_submitted'
    and p_status in ('needs_revision','withdrawn')
  then
    null;
  elsif v_user_id = v_report.submitter_id
    and v_solution.status in ('implementation_submitted','verified','approved')
    and p_status in ('approved','rejected','completed','needs_revision')
  then
    null;
  else
    raise exception 'The solution status transition is not permitted.'
      using errcode = '42501';
  end if;

  update public.solutions
  set status = p_status, updated_at = now()
  where id = p_solution_id
  returning * into v_solution;

  insert into public.solution_status_history (
    solution_id, from_status, to_status, changed_by
  )
  values (
    p_solution_id,
    v_old_status,
    p_status,
    v_user_id
  );

  return jsonb_build_object(
    'solution_id', v_solution.id,
    'report_id', v_solution.report_id,
    'status', v_solution.status,
    'stage', v_solution.stage,
    'updated_at', v_solution.updated_at
  );
end;
$$;

commit;

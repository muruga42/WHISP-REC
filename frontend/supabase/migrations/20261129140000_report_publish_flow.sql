begin;

alter table public.reports
  add column if not exists publication_status text not null default 'PUBLISHED',
  add column if not exists published_at timestamptz;

alter table public.reports
  drop constraint if exists reports_publication_status_check;
alter table public.reports
  add constraint reports_publication_status_check
  check (publication_status in ('DRAFT', 'READY_TO_PUBLISH', 'PUBLISHED'));

update public.reports
set published_at = coalesce(published_at, created_at)
where visibility = 'community'
  and consent is true
  and publication_status = 'PUBLISHED';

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
    'publication_status', r.publication_status,
    'published_at', r.published_at,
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
    'visibility', r.visibility,
    'consent', r.consent,
    'created_at', r.created_at,
    'translations', coalesce((
      select jsonb_agg(to_jsonb(t) - 'created_by' order by t.created_at desc)
      from public.report_translations t
      where t.report_id = r.id
    ), '[]'::jsonb)
  )
  into v_report
  from public.reports r
  where r.id = p_report_id
    and (
      (
        r.publication_status = 'PUBLISHED'
        and r.visibility = 'community'
        and r.consent is true
      )
      or (
        auth.uid() is not null
        and r.submitter_id = auth.uid()
        and public.is_active_user()
      )
    );
  return v_report;
end;
$$;

create or replace function public.rec_publish_report(p_report_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_report public.reports%rowtype;
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'Authentication is required.' using errcode = '42501';
  end if;

  select * into v_report
  from public.reports
  where id = p_report_id and submitter_id = v_user_id
  for update;
  if not found then
    raise exception 'The report is not owned by the authenticated user.'
      using errcode = '42501';
  end if;
  if v_report.consent is distinct from true then
    raise exception 'Report consent is required.'
      using errcode = '42501';
  end if;
  if v_report.scope = 'personal' then
    update public.reports
    set publication_status = 'PUBLISHED',
        published_at = coalesce(published_at, now()),
        visibility = 'private'
    where id = p_report_id;
  elsif v_report.visibility <> 'community' then
    raise exception 'Community visibility is required for publication.'
      using errcode = '42501';
  else
    update public.reports
    set publication_status = 'PUBLISHED',
        published_at = coalesce(published_at, now())
    where id = p_report_id;
  end if;

  return jsonb_build_object(
    'report_id', p_report_id,
    'publication_status', 'PUBLISHED',
    'published_at', coalesce(
      (select published_at from public.reports where id = p_report_id),
      now()
    ),
    'visibility', (select visibility from public.reports where id = p_report_id)
  );
end;
$$;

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
          end,
        publication_status = 'DRAFT',
        published_at = null
    where id = v_report_id and submitter_id = v_user_id;
  end if;
  return v_result;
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
  if p_limit not between 1 and 50 or p_offset < 0 then
    raise exception 'Invalid report filters.' using errcode = '22023';
  end if;

  select count(*)::integer into v_total
  from public.reports r
  where r.publication_status = 'PUBLISHED'
    and r.scope = 'public'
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
      r.missing_information, r.occurrence_at, r.publication_status, r.published_at,
      r.severity, r.location_text, r.language, r.original_language_code,
      r.target_language_code, r.report_language_code, r.transcript,
      r.source_transcript, r.translated_transcript,
      r.report_language_transcript, r.affected_people, r.required_solution,
      r.evidence_files, r.status, r.created_at
    from public.reports r
    where r.publication_status = 'PUBLISHED'
      and r.scope = 'public'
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

revoke all on function public.rec_publish_report(uuid) from public, anon;
grant execute on function public.rec_publish_report(uuid) to authenticated;

revoke all on function public.rec_list_public_reports(text,text,text,text,integer,integer) from public;
grant execute on function public.rec_list_public_reports(text,text,text,text,integer,integer) to anon, authenticated;

commit;

begin;

alter table public.reports
  add column if not exists knowledge_report jsonb not null default '{}'::jsonb;
alter table public.reports
  add column if not exists report_type text not null default 'problem';

alter table public.reports
  drop constraint if exists reports_report_type_allowed;
alter table public.reports
  add constraint reports_report_type_allowed
  check (report_type in ('problem', 'knowledge'));

alter table public.reports
  drop constraint if exists reports_knowledge_report_object;
alter table public.reports
  add constraint reports_knowledge_report_object
  check (jsonb_typeof(knowledge_report) = 'object');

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
        knowledge_report = case
          when jsonb_typeof(p_report -> 'knowledge_report') = 'object'
            then p_report -> 'knowledge_report'
          else '{}'::jsonb
        end,
        report_type = case
          when p_report ->> 'report_type' = 'knowledge' then 'knowledge'
          else 'problem'
        end,
        publication_status = 'DRAFT',
        published_at = null
    where id = v_report_id and submitter_id = v_user_id;
  end if;
  return v_result;
end;
$$;

revoke all on function public.rec_submit_multilingual_report(jsonb) from public, anon;
grant execute on function public.rec_submit_multilingual_report(jsonb) to authenticated;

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
    'knowledge_report', coalesce(r.knowledge_report, '{}'::jsonb),
    'report_type', r.report_type,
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

revoke all on function public.rec_get_accessible_report(uuid) from public, anon;
grant execute on function public.rec_get_accessible_report(uuid) to anon, authenticated;

create or replace function public.rec_list_community_reports(
  p_query text default null,
  p_scope text default null,
  p_category text default null,
  p_location text default null,
  p_status text default null,
  p_sort text default 'newest',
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
  if p_limit not between 1 and 50
    or p_offset < 0
    or (p_scope is not null and p_scope not in ('public', 'personal', 'business'))
    or (p_status is not null and p_status not in ('open', 'in_progress', 'resolved', 'closed'))
    or p_sort not in ('newest', 'oldest')
  then
    raise exception 'Invalid community report filters.' using errcode = '22023';
  end if;

  select count(*)::integer into v_total
  from public.reports r
  where r.publication_status = 'PUBLISHED'
    and (r.scope = 'public' or r.report_type = 'knowledge')
    and r.visibility = 'community'
    and r.consent is true
    and (
      p_scope is null
      or r.report_type = 'knowledge'
      or r.scope = p_scope
    )
    and (p_query is null
      or r.title ilike '%' || p_query || '%'
      or r.summary ilike '%' || p_query || '%'
      or coalesce(r.report_language_transcript, '') ilike '%' || p_query || '%')
    and (p_category is null or r.category = p_category)
    and (p_location is null or coalesce(r.location_text, '') ilike '%' || p_location || '%')
    and (p_status is null or r.status = p_status);

  select coalesce(jsonb_agg(
    to_jsonb(page_row)
    order by
      case when p_sort = 'newest' then page_row.created_at end desc,
      case when p_sort = 'oldest' then page_row.created_at end asc,
      page_row.report_id
  ), '[]'::jsonb)
  into v_reports
  from (
    select
      r.id as report_id,
      r.scope,
      r.title,
      coalesce(nullif(btrim(r.report_language_transcript), ''), r.summary) as description,
      r.category,
      r.location_text,
      r.original_language_code,
      r.report_language_code,
      r.publication_status,
      r.status,
      r.created_at,
      r.published_at,
      coalesce(r.knowledge_report, '{}'::jsonb) as knowledge_report,
      r.report_type,
      'Community contributor'::text as contributor_label
    from public.reports r
    where r.publication_status = 'PUBLISHED'
      and (r.scope = 'public' or r.report_type = 'knowledge')
      and r.visibility = 'community'
      and r.consent is true
      and (
        p_scope is null
        or r.report_type = 'knowledge'
        or r.scope = p_scope
      )
      and (p_query is null
        or r.title ilike '%' || p_query || '%'
        or r.summary ilike '%' || p_query || '%'
        or coalesce(r.report_language_transcript, '') ilike '%' || p_query || '%')
      and (p_category is null or r.category = p_category)
      and (p_location is null or coalesce(r.location_text, '') ilike '%' || p_location || '%')
      and (p_status is null or r.status = p_status)
    order by
      case when p_sort = 'newest' then r.created_at end desc,
      case when p_sort = 'oldest' then r.created_at end asc,
      r.id
    limit p_limit offset p_offset
  ) page_row;

  return jsonb_build_object('reports', v_reports, 'total', v_total);
end;
$$;

revoke all on function public.rec_list_community_reports(text,text,text,text,text,text,integer,integer) from public;
grant execute on function public.rec_list_community_reports(text,text,text,text,text,text,integer,integer) to anon, authenticated;

commit;

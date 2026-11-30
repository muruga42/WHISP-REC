begin;

alter table public.solution_status_history
  add column if not exists solution_owner uuid,
  add column if not exists report_owner uuid;

update public.solution_status_history h
set solution_owner = s.proposed_by,
    report_owner = r.submitter_id
from public.solutions s
join public.reports r on r.id = s.report_id
where h.solution_id = s.id;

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
    'under_review','verified','approved','accepted','rejected',
    'needs_revision','withdrawn','in_progress',
    'implementation_submitted','completed'
  ) then
    raise exception 'Invalid solution status.' using errcode = '22023';
  end if;

  if v_user_id = v_report.submitter_id
    and v_solution.status in ('proposed', 'under_review')
    and p_status in (
      'under_review','accepted','rejected','needs_revision','withdrawn'
    )
  then
    null;
  elsif v_is_admin
    and v_solution.status in (
      'under_review','verified','approved','implementation_submitted'
    )
    and p_status in (
      'verified','approved','rejected','needs_revision','completed'
    )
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
  elsif v_user_id = v_report.submitter_id
    and v_solution.status in (
      'accepted','approved','under_review','implementation_submitted','verified'
    )
    and p_status in (
      'approved','rejected','completed','needs_revision','withdrawn'
    )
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
    solution_id, from_status, to_status, changed_by,
    solution_owner, report_owner
  )
  values (
    p_solution_id,
    v_old_status,
    p_status,
    v_user_id,
    v_solution.proposed_by,
    v_report.submitter_id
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

drop policy if exists solution_status_history_read_participants
  on public.solution_status_history;
create policy solution_status_history_read_participants
on public.solution_status_history for select to authenticated
using (
  changed_by = auth.uid()
  or solution_owner = auth.uid()
  or report_owner = auth.uid()
);

commit;

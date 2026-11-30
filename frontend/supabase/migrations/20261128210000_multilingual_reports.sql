-- Add multilingual report metadata without changing existing report content.
begin;

alter table public.engine03_rate_limit_windows
  drop constraint if exists engine03_rate_limit_windows_action_check;
alter table public.engine03_rate_limit_windows
  add constraint engine03_rate_limit_windows_action_check
  check (action in (
    'recording_upload',
    'speech_transcribe',
    'report_structure',
    'text_translate'
  ));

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
    when 'text_translate' then v_limit := 30;
    else
      raise exception 'Unsupported Engine 03 rate-limit action.'
        using errcode = '22023';
  end case;

  v_window_started_at := to_timestamp(
    floor(extract(epoch from clock_timestamp()) / v_window_seconds)
      * v_window_seconds
  );

  insert into public.engine03_rate_limit_windows as current_window (
    user_id, action, window_started_at, request_count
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
  returning current_window.window_started_at, current_window.request_count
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

alter table public.user_profiles
  drop constraint if exists user_profiles_preferred_language_check;
alter table public.user_profiles
  add constraint user_profiles_preferred_language_check
  check (preferred_language in (
    'en', 'hi',
    'en-IN', 'ta-IN', 'hi-IN', 'te-IN', 'ml-IN', 'kn-IN', 'bn-IN',
    'mr-IN', 'gu-IN', 'pa-IN', 'od-IN', 'as-IN', 'ur-IN', 'ne-IN',
    'kok-IN', 'ks-IN', 'sd-IN', 'sa-IN', 'sat-IN', 'mni-IN', 'brx-IN',
    'mai-IN', 'doi-IN'
  ));

alter table public.reports
  add column if not exists original_language_code text,
  add column if not exists target_language_code text,
  add column if not exists report_language_code text,
  add column if not exists source_transcript text,
  add column if not exists translated_transcript text,
  add column if not exists report_language_transcript text,
  add column if not exists affected_people text,
  add column if not exists required_solution text,
  add column if not exists evidence_files jsonb not null default '[]'::jsonb,
  add column if not exists status text not null default 'open';

update public.reports
set
  original_language_code = case lower(language)
    when 'tamil' then 'ta-IN'
    when 'hindi' then 'hi-IN'
    when 'telugu' then 'te-IN'
    when 'malayalam' then 'ml-IN'
    when 'kannada' then 'kn-IN'
    when 'bengali' then 'bn-IN'
    when 'marathi' then 'mr-IN'
    when 'gujarati' then 'gu-IN'
    when 'punjabi' then 'pa-IN'
    when 'odia' then 'od-IN'
    when 'assamese' then 'as-IN'
    when 'urdu' then 'ur-IN'
    when 'nepali' then 'ne-IN'
    else 'en-IN'
  end,
  target_language_code = case lower(language)
    when 'tamil' then 'ta-IN'
    when 'hindi' then 'hi-IN'
    when 'telugu' then 'te-IN'
    when 'malayalam' then 'ml-IN'
    when 'kannada' then 'kn-IN'
    when 'bengali' then 'bn-IN'
    when 'marathi' then 'mr-IN'
    when 'gujarati' then 'gu-IN'
    when 'punjabi' then 'pa-IN'
    when 'odia' then 'od-IN'
    when 'assamese' then 'as-IN'
    when 'urdu' then 'ur-IN'
    when 'nepali' then 'ne-IN'
    else 'en-IN'
  end,
  report_language_code = case lower(language)
    when 'tamil' then 'ta-IN'
    when 'hindi' then 'hi-IN'
    when 'telugu' then 'te-IN'
    when 'malayalam' then 'ml-IN'
    when 'kannada' then 'kn-IN'
    when 'bengali' then 'bn-IN'
    when 'marathi' then 'mr-IN'
    when 'gujarati' then 'gu-IN'
    when 'punjabi' then 'pa-IN'
    when 'odia' then 'od-IN'
    when 'assamese' then 'as-IN'
    when 'urdu' then 'ur-IN'
    when 'nepali' then 'ne-IN'
    else 'en-IN'
  end,
  source_transcript = transcript,
  translated_transcript = transcript,
  report_language_transcript = transcript
where original_language_code is null
   or target_language_code is null
   or report_language_code is null
   or source_transcript is null
   or translated_transcript is null
   or report_language_transcript is null;

alter table public.reports
  alter column original_language_code set default 'en-IN',
  alter column original_language_code set not null,
  alter column target_language_code set default 'en-IN',
  alter column target_language_code set not null,
  alter column report_language_code set default 'en-IN',
  alter column report_language_code set not null,
  alter column source_transcript set not null,
  alter column translated_transcript set not null,
  alter column report_language_transcript set not null;

alter table public.reports
  add constraint reports_original_language_code_allowed
    check (original_language_code in (
      'en-IN', 'ta-IN', 'hi-IN', 'te-IN', 'ml-IN', 'kn-IN', 'bn-IN',
      'mr-IN', 'gu-IN', 'pa-IN', 'od-IN', 'as-IN', 'ur-IN', 'ne-IN',
      'kok-IN', 'ks-IN', 'sd-IN', 'sa-IN', 'sat-IN', 'mni-IN', 'brx-IN',
      'mai-IN', 'doi-IN'
    )) not valid,
  add constraint reports_target_language_code_allowed
    check (target_language_code in (
      'en-IN', 'ta-IN', 'hi-IN', 'te-IN', 'ml-IN', 'kn-IN', 'bn-IN',
      'mr-IN', 'gu-IN', 'pa-IN', 'od-IN', 'as-IN', 'ur-IN', 'ne-IN',
      'kok-IN', 'ks-IN', 'sd-IN', 'sa-IN', 'sat-IN', 'mni-IN', 'brx-IN',
      'mai-IN', 'doi-IN'
    )) not valid,
  add constraint reports_report_language_code_allowed
    check (report_language_code in (
      'en-IN', 'ta-IN', 'hi-IN', 'te-IN', 'ml-IN', 'kn-IN', 'bn-IN',
      'mr-IN', 'gu-IN', 'pa-IN', 'od-IN', 'as-IN', 'ur-IN', 'ne-IN',
      'kok-IN', 'ks-IN', 'sd-IN', 'sa-IN', 'sat-IN', 'mni-IN', 'brx-IN',
      'mai-IN', 'doi-IN'
    )) not valid,
  add constraint reports_source_transcript_length
    check (char_length(btrim(source_transcript)) between 5 and 6000) not valid,
  add constraint reports_translated_transcript_length
    check (char_length(btrim(translated_transcript)) between 5 and 20000) not valid,
  add constraint reports_report_language_transcript_length
    check (char_length(btrim(report_language_transcript)) between 5 and 20000) not valid,
  add constraint reports_affected_people_length
    check (affected_people is null or char_length(btrim(affected_people)) between 2 and 500) not valid,
  add constraint reports_required_solution_length
    check (required_solution is null or char_length(btrim(required_solution)) between 2 and 800) not valid,
  add constraint reports_evidence_files_array
    check (jsonb_typeof(evidence_files) = 'array') not valid,
  add constraint reports_status_allowed
    check (status in ('open', 'in_progress', 'resolved', 'closed')) not valid;

create table if not exists public.report_translations (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports(id) on delete cascade,
  language_code text not null check (language_code in (
    'en-IN', 'ta-IN', 'hi-IN', 'te-IN', 'ml-IN', 'kn-IN', 'bn-IN',
    'mr-IN', 'gu-IN', 'pa-IN', 'od-IN', 'as-IN', 'ur-IN', 'ne-IN',
    'kok-IN', 'ks-IN', 'sd-IN', 'sa-IN', 'sat-IN', 'mni-IN', 'brx-IN',
    'mai-IN', 'doi-IN'
  )),
  translated_transcript text not null
    check (char_length(btrim(translated_transcript)) between 1 and 20000),
  title text not null check (char_length(btrim(title)) between 3 and 120),
  summary text not null check (char_length(btrim(summary)) between 10 and 800),
  affected_people text,
  required_solution text,
  location_text text,
  created_by uuid not null references public.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists report_translations_latest_idx
  on public.report_translations (report_id, language_code, created_at desc);
alter table public.report_translations enable row level security;
revoke all on public.report_translations from public, anon, authenticated;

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
  if jsonb_typeof(p_report) is distinct from 'object'
    or p_report ->> 'original_language_code' not in (
      'en-IN', 'ta-IN', 'hi-IN', 'te-IN', 'ml-IN', 'kn-IN', 'bn-IN',
      'mr-IN', 'gu-IN', 'pa-IN', 'od-IN', 'as-IN', 'ur-IN', 'ne-IN',
      'kok-IN', 'ks-IN', 'sd-IN', 'sa-IN', 'sat-IN', 'mni-IN', 'brx-IN',
      'mai-IN', 'doi-IN'
    )
    or p_report ->> 'target_language_code' not in (
      'en-IN', 'ta-IN', 'hi-IN', 'te-IN', 'ml-IN', 'kn-IN', 'bn-IN',
      'mr-IN', 'gu-IN', 'pa-IN', 'od-IN', 'as-IN', 'ur-IN', 'ne-IN',
      'kok-IN', 'ks-IN', 'sd-IN', 'sa-IN', 'sat-IN', 'mni-IN', 'brx-IN',
      'mai-IN', 'doi-IN'
    )
    or p_report ->> 'report_language_code' not in (
      'en-IN', 'ta-IN', 'hi-IN', 'te-IN', 'ml-IN', 'kn-IN', 'bn-IN',
      'mr-IN', 'gu-IN', 'pa-IN', 'od-IN', 'as-IN', 'ur-IN', 'ne-IN',
      'kok-IN', 'ks-IN', 'sd-IN', 'sa-IN', 'sat-IN', 'mni-IN', 'brx-IN',
      'mai-IN', 'doi-IN'
    )
    or char_length(btrim(coalesce(p_report ->> 'source_transcript', ''))) not between 5 and 6000
    or char_length(btrim(coalesce(p_report ->> 'translated_transcript', ''))) not between 5 and 20000
    or char_length(btrim(coalesce(p_report ->> 'report_language_transcript', ''))) not between 5 and 20000
  then
    raise exception 'Invalid multilingual report metadata.'
      using errcode = '22023';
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
        evidence_files = coalesce(p_report -> 'evidence_files', '[]'::jsonb)
    where id = v_report_id and submitter_id = v_user_id;
    if not found then
      raise exception 'The report could not be updated.'
        using errcode = '42501';
    end if;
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
  if p_limit not between 1 and 50 or p_offset < 0
    or (p_language is not null and p_language not in (
      'en-IN', 'ta-IN', 'hi-IN', 'te-IN', 'ml-IN', 'kn-IN', 'bn-IN',
      'mr-IN', 'gu-IN', 'pa-IN', 'od-IN', 'as-IN', 'ur-IN', 'ne-IN',
      'kok-IN', 'ks-IN', 'sd-IN', 'sa-IN', 'sat-IN', 'mni-IN', 'brx-IN',
      'mai-IN', 'doi-IN'
    ))
  then
    raise exception 'Invalid report filters.' using errcode = '22023';
  end if;

  select count(*)::integer into v_total
  from public.reports r
  where r.visibility = 'community' and r.consent is true
    and (p_query is null or r.title ilike '%' || p_query || '%' or r.summary ilike '%' || p_query || '%')
    and (p_category is null or r.category = p_category)
    and (p_location is null or coalesce(r.location_text, '') ilike '%' || p_location || '%')
    and (p_language is null or r.original_language_code = p_language
      or r.target_language_code = p_language or r.report_language_code = p_language);

  select coalesce(jsonb_agg(to_jsonb(page_row) order by page_row.created_at desc), '[]'::jsonb)
  into v_reports
  from (
    select r.id as report_id, r.scope, r.title, r.summary, r.category,
      r.severity, r.location_text, r.language, r.original_language_code,
      r.target_language_code, r.report_language_code, r.transcript,
      r.source_transcript, r.translated_transcript,
      r.report_language_transcript, r.affected_people, r.required_solution,
      r.evidence_files, r.status, r.created_at
    from public.reports r
    where r.visibility = 'community' and r.consent is true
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
      or (auth.uid() is not null and r.submitter_id = auth.uid()
        and public.is_active_user())
    );
  return v_report;
end;
$$;

create or replace function public.rec_register_report_translation(
  p_report_id uuid,
  p_language_code text,
  p_translated_transcript text,
  p_title text,
  p_summary text,
  p_affected_people text,
  p_required_solution text,
  p_location_text text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_translation public.report_translations;
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'An active registered account is required.'
      using errcode = '42501';
  end if;
  if p_language_code not in (
    'en-IN', 'ta-IN', 'hi-IN', 'te-IN', 'ml-IN', 'kn-IN', 'bn-IN',
    'mr-IN', 'gu-IN', 'pa-IN', 'od-IN', 'as-IN', 'ur-IN', 'ne-IN',
    'kok-IN', 'ks-IN', 'sd-IN', 'sa-IN', 'sat-IN', 'mni-IN', 'brx-IN',
    'mai-IN', 'doi-IN'
  )
    or char_length(btrim(coalesce(p_translated_transcript, ''))) not between 1 and 20000
    or char_length(btrim(coalesce(p_title, ''))) not between 3 and 120
    or char_length(btrim(coalesce(p_summary, ''))) not between 10 and 800
    or (p_affected_people is not null and char_length(btrim(p_affected_people)) > 500)
    or (p_required_solution is not null and char_length(btrim(p_required_solution)) > 800)
    or (p_location_text is not null and char_length(btrim(p_location_text)) > 160)
  then
    raise exception 'Invalid report translation.' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.reports r where r.id = p_report_id
      and ((r.visibility = 'community' and r.consent is true)
        or (r.submitter_id = v_user_id and public.is_active_user()))
  ) then
    raise exception 'The report is not accessible.'
      using errcode = '42501';
  end if;

  insert into public.report_translations (
    report_id, language_code, translated_transcript, title, summary,
    affected_people, required_solution, location_text, created_by
  )
  values (
    p_report_id, p_language_code, btrim(p_translated_transcript),
    btrim(p_title), btrim(p_summary), nullif(btrim(p_affected_people), ''),
    nullif(btrim(p_required_solution), ''), nullif(btrim(p_location_text), ''),
    v_user_id
  )
  returning * into v_translation;
  return jsonb_build_object(
    'id', v_translation.id,
    'report_id', v_translation.report_id,
    'language_code', v_translation.language_code,
    'translated_transcript', v_translation.translated_transcript,
    'title', v_translation.title,
    'summary', v_translation.summary,
    'affected_people', v_translation.affected_people,
    'required_solution', v_translation.required_solution,
    'location_text', v_translation.location_text,
    'created_at', v_translation.created_at
  );
end;
$$;

revoke all on function public.rec_submit_multilingual_report(jsonb)
  from public, anon, authenticated;
grant execute on function public.rec_submit_multilingual_report(jsonb)
  to authenticated;
revoke all on function public.rec_list_public_reports(text, text, text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.rec_list_public_reports(text, text, text, text, integer, integer)
  to anon, authenticated;
revoke all on function public.rec_get_accessible_report(uuid)
  from public, anon, authenticated;
grant execute on function public.rec_get_accessible_report(uuid)
  to anon, authenticated;
revoke all on function public.rec_register_report_translation(uuid, text, text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.rec_register_report_translation(uuid, text, text, text, text, text, text, text)
  to authenticated;

commit;

-- Preserve provider confidence honestly: Saaras returns language confidence,
-- but does not provide ASR transcript or segment confidence scores.
begin;

alter table public.transcripts
  alter column language_confidence drop not null,
  alter column overall_confidence drop not null,
  alter column low_confidence drop not null;

alter table public.transcript_segments
  alter column confidence drop not null;

create or replace function public.register_my_transcript(
  p_transcript_id uuid,
  p_audio_id uuid,
  p_reprocess_of uuid,
  p_original_text text,
  p_normalised_text text,
  p_detected_language text,
  p_language_confidence real,
  p_overall_confidence real,
  p_low_confidence boolean,
  p_confidence_threshold real,
  p_audio_duration_ms integer,
  p_model_name text,
  p_model_version text,
  p_segments jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_audio_user_id uuid;
  v_parent_audio_id uuid;
  v_segment jsonb;
  v_start_text text;
  v_end_text text;
  v_confidence_text text;
  v_start_ms integer;
  v_end_ms integer;
  v_confidence real;
  v_segment_index integer := 0;
  v_expected_start_ms integer := 0;
  v_transcript public.transcripts;
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'An active registered account is required.'
      using errcode = '42501';
  end if;

  select recording.user_id
    into v_audio_user_id
    from public.voice_recordings as recording
    where recording.id = p_audio_id;
  if not found or v_audio_user_id is distinct from v_user_id then
    raise exception 'The audio recording is not accessible.'
      using errcode = '42501';
  end if;

  if p_reprocess_of is not null then
    select transcript.audio_id
      into v_parent_audio_id
      from public.transcripts as transcript
      where transcript.id = p_reprocess_of
        and transcript.user_id = v_user_id;
    if not found or v_parent_audio_id is distinct from p_audio_id then
      raise exception 'The transcript cannot be reprocessed.'
        using errcode = '42501';
    end if;
  end if;

  if p_transcript_id is null
    or p_original_text is null
    or length(p_original_text) not between 1 and 50000
    or p_normalised_text is null
    or length(p_normalised_text) not between 1 and 50000
    or p_detected_language is null
    or length(p_detected_language) not between 2 and 20
    or (
      p_language_confidence is not null
      and p_language_confidence not between 0 and 1
    )
    or (
      (p_overall_confidence is null) <> (p_low_confidence is null)
    )
    or (
      p_overall_confidence is not null
      and (
        p_overall_confidence not between 0 and 1
        or p_low_confidence is distinct from
          (p_overall_confidence < p_confidence_threshold)
      )
    )
    or p_confidence_threshold is null
    or p_confidence_threshold not between 0 and 1
    or p_audio_duration_ms is null
    or p_audio_duration_ms <= 0
    or p_model_name is null
    or length(p_model_name) not between 1 and 200
    or p_model_version is null
    or length(p_model_version) not between 1 and 200
  then
    raise exception 'Invalid transcript metadata.'
      using errcode = '22023';
  end if;
  if p_segments is null
    or jsonb_typeof(p_segments) is distinct from 'array'
  then
    raise exception 'Transcript segments must be an array.'
      using errcode = '22023';
  end if;
  if jsonb_array_length(p_segments) not between 1 and 5000 then
    raise exception 'Transcript segment count is invalid.'
      using errcode = '22023';
  end if;

  insert into public.transcripts (
    id, user_id, audio_id, reprocess_of, original_text, normalised_text,
    detected_language, language_confidence, overall_confidence,
    low_confidence, confidence_threshold, audio_duration_ms, model_name,
    model_version
  )
  values (
    p_transcript_id, v_user_id, p_audio_id, p_reprocess_of, p_original_text,
    p_normalised_text, p_detected_language, p_language_confidence,
    p_overall_confidence, p_low_confidence, p_confidence_threshold,
    p_audio_duration_ms, p_model_name, p_model_version
  )
  returning * into v_transcript;

  for v_segment in select value from jsonb_array_elements(p_segments)
  loop
    if jsonb_typeof(v_segment) is distinct from 'object' then
      raise exception 'Invalid transcript segment.'
        using errcode = '22023';
    end if;
    v_start_text := v_segment ->> 'start_ms';
    v_end_text := v_segment ->> 'end_ms';
    v_confidence_text := v_segment ->> 'confidence';
    if v_start_text is null
      or v_start_text !~ '^[0-9]{1,10}$'
      or v_end_text is null
      or v_end_text !~ '^[0-9]{1,10}$'
      or (
        v_confidence_text is not null
        and v_confidence_text !~ '^(0(\.[0-9]+)?|1(\.0+)?)$'
      )
      or jsonb_typeof(v_segment -> 'text') is distinct from 'string'
    then
      raise exception 'Invalid transcript segment fields.'
        using errcode = '22023';
    end if;
    v_start_ms := v_start_text::integer;
    v_end_ms := v_end_text::integer;
    v_confidence := case
      when v_confidence_text is null then null
      else v_confidence_text::real
    end;
    if v_start_ms <> v_expected_start_ms
      or v_end_ms <= v_start_ms
      or v_end_ms > p_audio_duration_ms
      or (
        v_confidence is not null
        and v_confidence not between 0 and 1
      )
    then
      raise exception 'Transcript segments do not cover the audio.'
        using errcode = '22023';
    end if;

    insert into public.transcript_segments (
      transcript_id, segment_index, start_ms, end_ms, text, confidence
    )
    values (
      p_transcript_id, v_segment_index, v_start_ms, v_end_ms,
      v_segment ->> 'text', v_confidence
    );
    v_segment_index := v_segment_index + 1;
    v_expected_start_ms := v_end_ms;
  end loop;

  if v_expected_start_ms <> p_audio_duration_ms then
    raise exception 'Transcript segments do not cover the audio.'
      using errcode = '22023';
  end if;

  return jsonb_build_object(
    'id', v_transcript.id,
    'audio_id', v_transcript.audio_id,
    'created_at', v_transcript.created_at
  );
end;
$$;

revoke all on function public.register_my_transcript(
  uuid, uuid, uuid, text, text, text, real, real, boolean, real, integer,
  text, text, jsonb
) from public, anon, authenticated;
grant execute on function public.register_my_transcript(
  uuid, uuid, uuid, text, text, text, real, real, boolean, real, integer,
  text, text, jsonb
) to authenticated;

commit;

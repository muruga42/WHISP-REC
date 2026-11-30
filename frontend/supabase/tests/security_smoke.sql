-- Read-only schema/privilege smoke checks. Run only against local/staging.
-- This does not create test users, change privileges, or mutate application data.
do $$
declare
  v_table text;
  v_rls_enabled boolean;
begin
  foreach v_table in array array[
    'public.users',
    'public.user_profiles',
    'public.user_roles',
    'public.clusters',
    'public.reports',
    'public.solutions',
    'public.voice_recordings',
    'public.transcripts',
    'public.transcript_segments',
    'public.user_capabilities',
    'public.organizations',
    'public.organization_memberships',
    'public.identity_audit_log'
  ]
  loop
    select c.relrowsecurity
    into v_rls_enabled
    from pg_class c
    where c.oid = v_table::regclass;

    if not coalesce(v_rls_enabled, false) then
      raise exception 'RLS is not enabled on %.', v_table;
    end if;
  end loop;

  if has_table_privilege('anon', 'public.users', 'select')
    or has_table_privilege('anon', 'public.user_profiles', 'select')
    or has_table_privilege('anon', 'public.user_roles', 'select')
    or has_table_privilege('anon', 'public.reports', 'select')
    or has_table_privilege('anon', 'public.solutions', 'select')
    or has_table_privilege('anon', 'public.voice_recordings', 'select')
    or has_table_privilege('anon', 'public.transcripts', 'select')
    or has_table_privilege('anon', 'public.transcript_segments', 'select')
    or has_table_privilege('anon', 'public.user_capabilities', 'select')
    or has_table_privilege('anon', 'public.organizations', 'select')
    or has_table_privilege('anon', 'public.organization_memberships', 'select')
    or has_table_privilege('anon', 'public.identity_audit_log', 'select')
  then
    raise exception 'Anonymous role has a forbidden direct table SELECT grant.';
  end if;

  if has_column_privilege('anon', 'public.clusters', 'centroid_lat', 'select')
    or has_column_privilege('anon', 'public.clusters', 'centroid_lng', 'select')
    or has_column_privilege('anon', 'public.clusters', 'tag_set', 'select')
  then
    raise exception 'Anonymous role can read internal cluster coordinates or tags.';
  end if;

  if has_column_privilege('authenticated', 'public.users', 'email', 'update')
    or has_column_privilege('authenticated', 'public.users', 'account_status', 'update')
    or has_table_privilege('authenticated', 'public.user_profiles', 'update')
    or has_table_privilege('authenticated', 'public.user_roles', 'insert')
    or has_table_privilege('authenticated', 'public.user_roles', 'delete')
    or has_table_privilege('authenticated', 'public.user_capabilities', 'insert')
    or has_table_privilege('authenticated', 'public.user_capabilities', 'update')
    or has_table_privilege('authenticated', 'public.user_capabilities', 'delete')
    or has_table_privilege('authenticated', 'public.organizations', 'insert')
    or has_table_privilege('authenticated', 'public.organizations', 'update')
    or has_table_privilege('authenticated', 'public.organizations', 'delete')
    or has_table_privilege('authenticated', 'public.organization_memberships', 'insert')
    or has_table_privilege('authenticated', 'public.organization_memberships', 'update')
    or has_table_privilege('authenticated', 'public.organization_memberships', 'delete')
    or has_table_privilege('authenticated', 'public.identity_audit_log', 'insert')
    or has_table_privilege('authenticated', 'public.identity_audit_log', 'update')
    or has_table_privilege('authenticated', 'public.identity_audit_log', 'delete')
  then
    raise exception 'Authenticated role has an unexpected direct identity/profile/role write grant.';
  end if;

  if has_function_privilege('anon', 'public.rec_submit_report(jsonb)', 'execute')
    or has_function_privilege('anon', 'public.rec_submit_solution(jsonb)', 'execute')
  then
    raise exception 'Anonymous role can execute an authenticated write RPC.';
  end if;

  if not has_function_privilege(
    'authenticated',
    'public.rec_submit_report(jsonb)',
    'execute'
  ) or not has_function_privilege(
    'authenticated',
    'public.rec_submit_solution(jsonb)',
    'execute'
  ) then
    raise exception 'Authenticated role lacks a required write RPC grant.';
  end if;

  if has_function_privilege(
    'anon',
    'public.complete_my_registration(text,public.platform_role[],public.reporting_privacy,boolean)',
    'execute'
  ) or has_function_privilege(
    'anon',
    'public.update_my_profile(text,text,text,public.reporting_privacy,text,public.platform_role[])',
    'execute'
  ) or has_function_privilege(
    'anon',
    'public.admin_update_user(uuid,public.account_status,public.platform_role[])',
    'execute'
  ) or has_function_privilege(
    'anon',
    'public.is_registered_user()',
    'execute'
  ) then
    raise exception 'Anonymous role can execute an authenticated identity RPC.';
  end if;

  if has_function_privilege(
    'anon',
    'public.set_my_capabilities(text[])',
    'execute'
  ) or has_function_privilege(
    'anon',
    'public.complete_my_identity_registration(text,public.platform_role[],public.reporting_privacy,boolean,text[])',
    'execute'
  ) or has_function_privilege(
    'anon',
    'public.update_my_identity_profile(text,text,text,public.reporting_privacy,text,public.platform_role[],text[])',
    'execute'
  ) or has_function_privilege(
    'anon',
    'public.create_my_organization(text,text,text,text,text)',
    'execute'
  ) or has_function_privilege(
    'anon',
    'public.list_my_organizations()',
    'execute'
  ) or has_function_privilege(
    'anon',
    'public.submit_my_organization_verification(uuid)',
    'execute'
  ) or has_function_privilege(
    'anon',
    'public.list_organization_verification_queue()',
    'execute'
  ) or has_function_privilege(
    'anon',
    'public.review_organization_verification(uuid,text,text)',
    'execute'
  ) then
    raise exception 'Anonymous role can execute a multi-stakeholder identity RPC.';
  end if;

  if not has_function_privilege(
    'authenticated',
    'public.set_my_capabilities(text[])',
    'execute'
  ) or not has_function_privilege(
    'authenticated',
    'public.complete_my_identity_registration(text,public.platform_role[],public.reporting_privacy,boolean,text[])',
    'execute'
  ) or not has_function_privilege(
    'authenticated',
    'public.update_my_identity_profile(text,text,text,public.reporting_privacy,text,public.platform_role[],text[])',
    'execute'
  ) or not has_function_privilege(
    'authenticated',
    'public.create_my_organization(text,text,text,text,text)',
    'execute'
  ) or not has_function_privilege(
    'authenticated',
    'public.list_my_organizations()',
    'execute'
  ) or not has_function_privilege(
    'authenticated',
    'public.submit_my_organization_verification(uuid)',
    'execute'
  ) or not has_function_privilege(
    'authenticated',
    'public.list_organization_verification_queue()',
    'execute'
  ) or not has_function_privilege(
    'authenticated',
    'public.review_organization_verification(uuid,text,text)',
    'execute'
  ) then
    raise exception 'Authenticated role lacks a required identity workflow RPC.';
  end if;

  if not has_function_privilege(
    'authenticated',
    'public.complete_my_registration(text,public.platform_role[],public.reporting_privacy,boolean)',
    'execute'
  ) or not has_function_privilege(
    'authenticated',
    'public.update_my_profile(text,text,text,public.reporting_privacy,text,public.platform_role[])',
    'execute'
  ) or not has_function_privilege(
    'authenticated',
    'public.admin_update_user(uuid,public.account_status,public.platform_role[])',
    'execute'
  ) or not has_function_privilege(
    'authenticated',
    'public.is_registered_user()',
    'execute'
  ) then
    raise exception 'Authenticated role lacks a required identity-management RPC grant.';
  end if;

  if has_function_privilege(
    'anon',
    'public.register_my_voice_recording(uuid,text,text,integer,integer)',
    'execute'
  ) or not has_function_privilege(
    'authenticated',
    'public.register_my_voice_recording(uuid,text,text,integer,integer)',
    'execute'
  ) then
    raise exception 'Voice recording registration RPC grants are incorrect.';
  end if;

  if has_table_privilege('authenticated', 'public.voice_recordings', 'insert')
    or has_table_privilege('authenticated', 'public.voice_recordings', 'update')
    or has_table_privilege('authenticated', 'public.voice_recordings', 'delete')
    or not has_table_privilege('authenticated', 'public.voice_recordings', 'select')
  then
    raise exception 'Authenticated role has an unexpected direct recording write grant.';
  end if;

  if has_function_privilege(
    'anon',
    'public.register_my_transcript(uuid,uuid,uuid,text,text,text,real,real,boolean,real,integer,text,text,jsonb)',
    'execute'
  ) or not has_function_privilege(
    'authenticated',
    'public.register_my_transcript(uuid,uuid,uuid,text,text,text,real,real,boolean,real,integer,text,text,jsonb)',
    'execute'
  ) then
    raise exception 'Transcript registration RPC grants are incorrect.';
  end if;

  if not has_function_privilege(
    'anon',
    'public.rec_list_public_clusters(text,text,integer,integer)',
    'execute'
  ) or not has_function_privilege(
    'authenticated',
    'public.rec_list_public_clusters(text,text,integer,integer)',
    'execute'
  ) then
    raise exception 'Public discovery RPC grants are incorrect.';
  end if;

  if has_table_privilege('authenticated', 'public.transcripts', 'insert')
    or has_table_privilege('authenticated', 'public.transcripts', 'update')
    or has_table_privilege('authenticated', 'public.transcripts', 'delete')
    or not has_table_privilege('authenticated', 'public.transcripts', 'select')
    or has_table_privilege('authenticated', 'public.transcript_segments', 'insert')
    or has_table_privilege('authenticated', 'public.transcript_segments', 'update')
    or has_table_privilege('authenticated', 'public.transcript_segments', 'delete')
    or not has_table_privilege('authenticated', 'public.transcript_segments', 'select')
  then
    raise exception 'Authenticated role has an unexpected transcript write grant.';
  end if;

  if not exists (
    select 1
    from pg_trigger
    where tgrelid = 'public.transcripts'::regclass
      and tgname = 'transcripts_original_immutable'
      and not tgisinternal
  ) then
    raise exception 'Original transcript immutability trigger is missing.';
  end if;

  if exists (
    select 1 from storage.buckets
    where id = 'voice-recordings' and public
  ) or not exists (
    select 1 from storage.buckets
    where id = 'voice-recordings'
      and file_size_limit = 26214400
      and allowed_mime_types = array[
        'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav'
      ]
  ) then
    raise exception 'Private voice recording bucket configuration is incorrect.';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.reports'::regclass
      and conname = 'reports_location_text_length'
  ) or not exists (
    select 1 from pg_constraint
    where conrelid = 'public.reports'::regclass
      and conname = 'reports_responsible_party_length'
  ) then
    raise exception 'Report text length constraints are missing.';
  end if;

  raise notice 'Supabase schema and privilege smoke checks passed.';
end;
$$;

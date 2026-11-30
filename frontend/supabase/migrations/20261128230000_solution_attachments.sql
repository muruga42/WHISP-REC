begin;

create table if not exists public.solution_attachments (
  id uuid primary key,
  solution_id uuid not null references public.solutions(id) on delete cascade,
  uploader_id uuid not null references public.users(id) on delete cascade,
  storage_path text not null unique,
  file_name text not null check (char_length(btrim(file_name)) between 1 and 180),
  content_type text not null check (content_type in (
    'application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'text/plain'
  )),
  file_size_bytes integer not null check (file_size_bytes between 1 and 10485760),
  created_at timestamptz not null default now()
);

create index if not exists solution_attachments_solution_created_idx
  on public.solution_attachments (solution_id, created_at);

alter table public.solution_attachments enable row level security;
revoke all on public.solution_attachments from public, anon, authenticated;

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
    select 1 from public.reports r where r.id = p_report_id
      and ((r.visibility = 'community' and r.consent is true)
        or (auth.uid() is not null and r.submitter_id = auth.uid()
          and public.is_active_user()))
  ) then
    raise exception 'The report is not accessible.'
      using errcode = '42501';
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
    'can_communicate',
      auth.uid() is not null
      and auth.uid() in (s.proposed_by, r.submitter_id)
      and public.is_registered_user(),
    'can_accept',
      coalesce(
        auth.uid() = r.submitter_id
        and s.status = 'proposed'
        and public.is_registered_user(),
        false
      ),
    'can_progress',
      coalesce(
        auth.uid() = s.proposed_by
        and s.status in ('accepted', 'in_progress')
        and public.is_registered_user(),
        false
      ),
    'can_submit_feedback',
      coalesce(
        auth.uid() = r.submitter_id
        and s.status = 'completed'
        and public.is_registered_user(),
        false
      ),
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

insert into storage.buckets (
  id, name, public, file_size_limit, allowed_mime_types
)
values (
  'solution-attachments',
  'solution-attachments',
  false,
  10485760,
  array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'text/plain']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create or replace function public.rec_can_access_solution(p_solution_id text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select exists (
    select 1
    from public.solutions s
    join public.reports r on r.id = s.report_id
    where s.id::text = p_solution_id
      and auth.uid() in (s.proposed_by, r.submitter_id)
      and public.is_registered_user()
  );
$$;

revoke all on function public.rec_can_access_solution(text)
  from public, anon, authenticated;
grant execute on function public.rec_can_access_solution(text)
  to authenticated;

drop policy if exists solution_attachments_storage_participant_read
  on storage.objects;
create policy solution_attachments_storage_participant_read
on storage.objects for select to authenticated
using (
  bucket_id = 'solution-attachments'
  and public.rec_can_access_solution((storage.foldername(name))[1])
);

drop policy if exists solution_attachments_storage_participant_insert
  on storage.objects;
create policy solution_attachments_storage_participant_insert
on storage.objects for insert to authenticated
with check (
  bucket_id = 'solution-attachments'
  and public.rec_can_access_solution((storage.foldername(name))[1])
  and (storage.foldername(name))[2] = (select auth.uid())::text
  and public.is_registered_user()
);

drop policy if exists solution_attachments_storage_uploader_delete
  on storage.objects;
create policy solution_attachments_storage_uploader_delete
on storage.objects for delete to authenticated
using (
  bucket_id = 'solution-attachments'
  and public.rec_can_access_solution((storage.foldername(name))[1])
  and (storage.foldername(name))[2] = (select auth.uid())::text
  and public.is_registered_user()
);

create or replace function public.rec_register_solution_attachment(
  p_attachment_id uuid,
  p_solution_id uuid,
  p_storage_path text,
  p_file_name text,
  p_content_type text,
  p_file_size_bytes integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_attachment public.solution_attachments%rowtype;
  v_extension text;
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'An active registered account is required.'
      using errcode = '42501';
  end if;
  v_extension := case p_content_type
    when 'application/pdf' then 'pdf'
    when 'image/jpeg' then 'jpg'
    when 'image/png' then 'png'
    when 'image/webp' then 'webp'
    when 'text/plain' then 'txt'
    else null
  end;
  if v_extension is null
    or p_storage_path <> p_solution_id::text || '/' || v_user_id::text || '/'
      || p_attachment_id::text || '.' || v_extension
    or char_length(btrim(coalesce(p_file_name, ''))) not between 1 and 180
    or p_file_name ~ '[[:cntrl:]/\\]'
    or p_file_size_bytes not between 1 and 10485760
    or not public.rec_can_access_solution(p_solution_id::text)
  then
    raise exception 'Invalid solution attachment.'
      using errcode = '22023';
  end if;
  insert into public.solution_attachments (
    id, solution_id, uploader_id, storage_path, file_name,
    content_type, file_size_bytes
  )
  values (
    p_attachment_id, p_solution_id, v_user_id, p_storage_path,
    btrim(p_file_name), p_content_type, p_file_size_bytes
  )
  returning * into v_attachment;
  return jsonb_build_object(
    'id', v_attachment.id,
    'solution_id', v_attachment.solution_id,
    'file_name', v_attachment.file_name,
    'content_type', v_attachment.content_type,
    'file_size_bytes', v_attachment.file_size_bytes,
    'created_at', v_attachment.created_at
  );
end;
$$;

create or replace function public.rec_list_solution_attachments(
  p_solution_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_attachments jsonb;
begin
  if not public.rec_can_access_solution(p_solution_id::text) then
    raise exception 'The solution is not accessible.'
      using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id,
    'solution_id', a.solution_id,
    'file_name', a.file_name,
    'content_type', a.content_type,
    'file_size_bytes', a.file_size_bytes,
    'created_at', a.created_at
  ) order by a.created_at), '[]'::jsonb)
  into v_attachments
  from public.solution_attachments a
  where a.solution_id = p_solution_id;
  return jsonb_build_object('attachments', v_attachments);
end;
$$;

create or replace function public.rec_get_solution_attachment(
  p_attachment_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_attachment public.solution_attachments%rowtype;
begin
  select * into v_attachment
  from public.solution_attachments a
  where a.id = p_attachment_id
    and public.rec_can_access_solution(a.solution_id::text);
  if not found then
    raise exception 'The attachment is not accessible.'
      using errcode = '42501';
  end if;
  return jsonb_build_object(
    'id', v_attachment.id,
    'solution_id', v_attachment.solution_id,
    'storage_path', v_attachment.storage_path,
    'file_name', v_attachment.file_name,
    'content_type', v_attachment.content_type,
    'file_size_bytes', v_attachment.file_size_bytes
  );
end;
$$;

create or replace function public.rec_list_solution_feedback(
  p_solution_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_feedback jsonb;
begin
  if auth.uid() is null or not public.is_registered_user()
    or not exists (
      select 1
      from public.solutions s
      join public.reports r on r.id = s.report_id
      where s.id = p_solution_id
        and auth.uid() in (s.proposed_by, r.submitter_id)
    )
  then
    raise exception 'Solution feedback is not accessible.'
      using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'rating', f.rating,
    'feedback', f.feedback,
    'created_at', f.created_at,
    'updated_at', f.updated_at
  ) order by f.updated_at desc), '[]'::jsonb)
  into v_feedback
  from public.solution_feedback f
  where f.solution_id = p_solution_id;
  return jsonb_build_object(
    'feedback', v_feedback,
    'status', case when jsonb_array_length(v_feedback) = 0
      then 'not_submitted' else 'submitted' end
  );
end;
$$;

revoke all on function public.rec_register_solution_attachment(uuid, uuid, text, text, text, integer)
  from public, anon, authenticated;
grant execute on function public.rec_register_solution_attachment(uuid, uuid, text, text, text, integer)
  to authenticated;
revoke all on function public.rec_list_solution_attachments(uuid)
  from public, anon, authenticated;
grant execute on function public.rec_list_solution_attachments(uuid)
  to authenticated;
revoke all on function public.rec_get_solution_attachment(uuid)
  from public, anon, authenticated;
grant execute on function public.rec_get_solution_attachment(uuid)
  to authenticated;
revoke all on function public.rec_list_solution_feedback(uuid)
  from public, anon, authenticated;
grant execute on function public.rec_list_solution_feedback(uuid)
  to authenticated;
revoke all on function public.rec_list_report_solutions(uuid)
  from public, anon, authenticated;
grant execute on function public.rec_list_report_solutions(uuid)
  to anon, authenticated;

commit;

-- Private, authenticated voice recordings for Engine 02.
-- Additive only; do not apply to production without the documented review.
begin;

create table if not exists public.voice_recordings (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  storage_path text not null unique,
  content_type text not null
    check (content_type in ('audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav')),
  file_size_bytes integer not null
    check (file_size_bytes between 1 and 26214400),
  duration_ms integer not null check (duration_ms >= 0),
  created_at timestamptz not null default now()
);

create index if not exists voice_recordings_owner_created_idx
  on public.voice_recordings (user_id, created_at desc);

alter table public.voice_recordings enable row level security;

revoke all on public.voice_recordings from public, anon, authenticated;
grant select on public.voice_recordings to authenticated;

drop policy if exists voice_recordings_read_owner on public.voice_recordings;
create policy voice_recordings_read_owner
on public.voice_recordings for select to authenticated
using (user_id = (select auth.uid()) and public.is_active_user());

insert into storage.buckets (
  id, name, public, file_size_limit, allowed_mime_types
)
values (
  'voice-recordings',
  'voice-recordings',
  false,
  26214400,
  array['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists voice_recordings_storage_owner_read on storage.objects;
create policy voice_recordings_storage_owner_read
on storage.objects for select to authenticated
using (
  bucket_id = 'voice-recordings'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and public.is_registered_user()
);

drop policy if exists voice_recordings_storage_owner_insert on storage.objects;
create policy voice_recordings_storage_owner_insert
on storage.objects for insert to authenticated
with check (
  bucket_id = 'voice-recordings'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and public.is_registered_user()
);

drop policy if exists voice_recordings_storage_owner_delete on storage.objects;
create policy voice_recordings_storage_owner_delete
on storage.objects for delete to authenticated
using (
  bucket_id = 'voice-recordings'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and public.is_registered_user()
  and not exists (
    select 1
    from public.voice_recordings as recording
    where recording.storage_path = storage.objects.name
  )
);

create or replace function public.register_my_voice_recording(
  p_recording_id uuid,
  p_storage_path text,
  p_content_type text,
  p_file_size_bytes integer,
  p_duration_ms integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_extension text;
  v_recording public.voice_recordings;
begin
  if v_user_id is null or not public.is_registered_user() then
    raise exception 'An active registered account is required.'
      using errcode = '42501';
  end if;

  v_extension := case p_content_type
    when 'audio/webm' then 'webm'
    when 'audio/ogg' then 'ogg'
    when 'audio/mp4' then 'mp4'
    when 'audio/wav' then 'wav'
    else null
  end;
  if p_recording_id is null
    or v_extension is null
    or p_storage_path is distinct from (
      v_user_id::text || '/' || p_recording_id::text || '.' || v_extension
    )
    or p_file_size_bytes is null
    or p_file_size_bytes not between 1 and 26214400
    or p_duration_ms is null
    or p_duration_ms < 0
  then
    raise exception 'Invalid voice recording metadata.';
  end if;

  insert into public.voice_recordings (
    id, user_id, storage_path, content_type, file_size_bytes, duration_ms
  )
  values (
    p_recording_id,
    v_user_id,
    p_storage_path,
    p_content_type,
    p_file_size_bytes,
    p_duration_ms
  )
  returning * into v_recording;

  return jsonb_build_object(
    'id', v_recording.id,
    'content_type', v_recording.content_type,
    'file_size_bytes', v_recording.file_size_bytes,
    'duration_ms', v_recording.duration_ms,
    'created_at', v_recording.created_at
  );
end;
$$;

revoke all on function public.register_my_voice_recording(
  uuid, text, text, integer, integer
) from public, anon, authenticated;
grant execute on function public.register_my_voice_recording(
  uuid, text, text, integer, integer
) to authenticated;

commit;

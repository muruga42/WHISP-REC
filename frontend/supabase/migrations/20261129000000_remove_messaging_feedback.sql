begin;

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

drop function if exists public.rec_list_solution_messages(uuid);
drop function if exists public.rec_send_solution_message(uuid, text, text, text, text);
drop function if exists public.rec_get_solution_message_target(uuid);
drop function if exists public.rec_submit_solution_feedback(uuid, integer, text);
drop function if exists public.rec_list_solution_feedback(uuid);

commit;

begin;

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
    or p_scope not in ('public', 'personal', 'business') and p_scope is not null
    or p_status not in ('open', 'in_progress', 'resolved', 'closed') and p_status is not null
    or p_sort not in ('newest', 'oldest')
  then
    raise exception 'Invalid community report filters.' using errcode = '22023';
  end if;

  select count(*)::integer into v_total
  from public.reports r
  where r.publication_status = 'PUBLISHED'
    and r.scope = 'public'
    and r.visibility = 'community'
    and r.consent is true
    and (p_scope is null or r.scope = p_scope)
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
      r.published_at
    from public.reports r
    where r.publication_status = 'PUBLISHED'
      and r.scope = 'public'
      and r.visibility = 'community'
      and r.consent is true
      and (p_scope is null or r.scope = p_scope)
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

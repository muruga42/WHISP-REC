begin;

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
    select r.id as report_id, r.title, r.summary, r.category,
      r.location_text, r.original_language_code, r.report_language_code,
      r.status, r.created_at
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

revoke all on function public.rec_list_public_reports(text, text, text, text, integer, integer)
  from public;
grant execute on function public.rec_list_public_reports(text, text, text, text, integer, integer)
  to anon, authenticated;

commit;

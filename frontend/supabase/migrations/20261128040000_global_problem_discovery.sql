-- Public-only, paginated discovery for the global problem-solving prototype.
begin;

create or replace function public.rec_list_public_clusters(
  p_query text default null,
  p_category text default null,
  p_limit integer default 24,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_query text := nullif(btrim(p_query), '');
  v_total integer;
  v_clusters jsonb;
begin
  if v_query is not null and char_length(v_query) > 80 then
    raise exception 'Search query is too long.';
  end if;
  if p_category is not null and p_category not in (
    'water', 'roads', 'electricity', 'sanitation', 'transport', 'safety'
  ) then
    raise exception 'Invalid public problem category.';
  end if;
  if p_limit is null or p_limit not between 1 and 50
    or p_offset is null or p_offset not between 0 and 5000
  then
    raise exception 'Invalid discovery pagination.';
  end if;

  select count(*)::integer
    into v_total
    from public.clusters as cluster
    where cluster.scope = 'public'
      and (p_category is null or cluster.category = p_category)
      and (
        v_query is null
        or position(lower(v_query) in lower(cluster.label)) > 0
        or exists (
          select 1
          from public.reports as report
          where report.cluster_id = cluster.id
            and report.visibility = 'community'
            and (
              position(lower(v_query) in lower(report.title)) > 0
              or position(lower(v_query) in lower(report.summary)) > 0
              or exists (
                select 1
                from unnest(report.tags) as tag(value)
                where position(lower(v_query) in lower(tag.value)) > 0
              )
            )
        )
      );

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', page.id,
        'scope', page.scope,
        'category', page.category,
        'label', page.label,
        'report_count', page.report_count,
        'unique_contributor_count', page.unique_contributor_count,
        'status', page.status,
        'created_at', page.created_at,
        'updated_at', page.updated_at
      )
      order by page.updated_at desc, page.id
    ),
    '[]'::jsonb
  )
    into v_clusters
    from (
      select cluster.id, cluster.scope, cluster.category, cluster.label,
        cluster.report_count, cluster.unique_contributor_count, cluster.status,
        cluster.created_at, cluster.updated_at
      from public.clusters as cluster
      where cluster.scope = 'public'
        and (p_category is null or cluster.category = p_category)
        and (
          v_query is null
          or position(lower(v_query) in lower(cluster.label)) > 0
          or exists (
            select 1
            from public.reports as report
            where report.cluster_id = cluster.id
              and report.visibility = 'community'
              and (
                position(lower(v_query) in lower(report.title)) > 0
                or position(lower(v_query) in lower(report.summary)) > 0
                or exists (
                  select 1
                  from unnest(report.tags) as tag(value)
                  where position(lower(v_query) in lower(tag.value)) > 0
                )
              )
          )
        )
      order by cluster.updated_at desc, cluster.id
      limit p_limit
      offset p_offset
    ) as page;

  return jsonb_build_object('clusters', v_clusters, 'total', v_total);
end;
$$;

revoke all on function public.rec_list_public_clusters(text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.rec_list_public_clusters(text, text, integer, integer)
  to anon, authenticated;

commit;

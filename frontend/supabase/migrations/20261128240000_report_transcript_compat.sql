begin;

create or replace function public.fill_missing_multilingual_report_transcripts()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  new.source_transcript := coalesce(
    nullif(btrim(new.source_transcript), ''),
    new.transcript
  );
  new.translated_transcript := coalesce(
    nullif(btrim(new.translated_transcript), ''),
    new.transcript
  );
  new.report_language_transcript := coalesce(
    nullif(btrim(new.report_language_transcript), ''),
    new.transcript
  );
  return new;
end;
$$;

revoke all on function public.fill_missing_multilingual_report_transcripts()
  from public, anon, authenticated;

drop trigger if exists reports_fill_multilingual_transcripts
  on public.reports;
create trigger reports_fill_multilingual_transcripts
before insert on public.reports
for each row
execute function public.fill_missing_multilingual_report_transcripts();

commit;

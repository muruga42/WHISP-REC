# WHISP REC Existing Features Preservation

## KEEP

- Next.js App Router.
- FastAPI and existing route compatibility.
- Supabase Auth, RLS, storage, and restricted RPC patterns.
- Central Voice Engine.
- MediaRecorder and PCM/WAV fallback.
- Sarvam transcription and translation integrations.
- Manual report fallback.
- Public, personal, and business base scopes.
- Fixed category compatibility.
- Cluster and report discovery.
- Community solution proposal and attachment workflows.
- Organization and administrator pages.
- Existing profile and account workflows.

## EXTEND

- `/speak` now exposes SELF/PUBLIC/BUSINESS selection.
- `/confirm` exposes subcategory, required skills, status, missing information, and public occurrence time.
- `/reports/[reportId]` exposes provider relevance and verified organization proposal controls.
- `/organizations` supports provider authorization requests.
- `/admin/organizations` supports provider authorization review.
- Database migrations add classification fields and provider authorization data.

## FIX

- `/reports` public discovery is corrected to require `scope = public`.
- Solution status validation now includes the V2 lifecycle.
- `/speak` no longer uses `useSearchParams`, avoiding a production Suspense build failure.
- Provider-matching and solution payload syntax was compiled and tested.

## CONSOLIDATE

- `/solve/[clusterId]` remains compatible, while report-level submissions are the primary solution workflow.
- `/discover` remains cluster discovery.
- `/reports` remains direct report discovery.
- The existing AI solution-suggestion UI remains source-compatible but is disabled on the confirmation path; community and provider proposals are the prototype solution source.

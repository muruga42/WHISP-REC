# WhisperFlow AI — Supabase Database Architecture

## Status and safety

This document describes the inspected Next.js app and the migration at
[`frontend/supabase/migrations/20261128000000_whisperflow_application_schema.sql`](../frontend/supabase/migrations/20261128000000_whisperflow_application_schema.sql).
The migration was applied and verified only against the disposable local
Supabase stack. It has **not** been applied to any hosted or production project.
Do not apply it remotely without review, a backup, and explicit approval.

The repository previously had no versioned migration history. Its
[`frontend/supabase/schema.sql`](../frontend/supabase/schema.sql) is a legacy
bootstrap script, not a migration. Do not run that script after this migration:
it recreates older, anonymously callable write RPCs. The legacy script also
uses `CREATE TYPE IF NOT EXISTS`, which PostgreSQL does not support.

## 1. Inspected architecture

- `frontend/` is the active Next.js 16 App Router app. Its API route handlers
  call Supabase Auth, PostgREST table operations, RPCs, and Storage.
- `backend/` and `ai-service/` contain health-check-only FastAPI scaffolds and
  have no database integration.
- No Next.js Server Actions or migration runner/configuration was found.
- Supabase browser/server clients use `@supabase/ssr`; `frontend/proxy.ts`
  refreshes sessions and gates `/dashboard`, `/admin`, and `/profile`.
- Supabase clients are typed with `frontend/lib/database.types.ts`. Protected
  route handlers forward the verified user's JWT; the app does not require or
  instantiate a service-role client.

### Database/API references found

| App behavior | Database objects and access path |
|---|---|
| Auth account/profile/role creation | Supabase Auth signup and confirmation callback; registration RPC in `app/api/auth/register/route.ts` |
| Current identity | `users`, `user_profiles`, `user_roles` in `lib/server-identity.ts` through `app/api/identity/route.ts` |
| Profile edit and role changes | `users`, `user_profiles`, `user_roles` in `app/api/profile/route.ts` |
| Admin user listing/status/role changes | `users`, `user_profiles`, `user_roles` in `app/api/admin/users/route.ts` |
| Report submission | `rec_submit_report(jsonb)` from `app/api/reports/route.ts` |
| Cluster detail | `rec_get_cluster(uuid)` from `app/api/clusters/[id]/route.ts` |
| Solution proposal | `rec_submit_solution(jsonb)` from `app/api/solutions/route.ts` |
| Profile picture upload | Storage bucket `profile-pictures`, browser upload in `app/profile/setup/page.tsx` |
| Original voice recording | Private `voice-recordings` bucket and `voice_recordings` metadata, through authenticated FastAPI routes |

Report, solution, and voice-recording ownership are bound to the signed-in Auth
UID. Voice audio remains an original binary object; it is not transcribed or
structured by Engine 02.

## 2. Proposed tables and relationships

Supabase-managed `auth.users` remains the authentication source of truth. The
application schema includes seven app-owned tables:

| Table | Columns and types | Keys, constraints, indexes, timestamps |
|---|---|---|
| `public.users` | `id uuid`, `email text`, `full_name text`, `account_status account_status`, `terms_accepted_at timestamptz nullable`, `created_at timestamptz`, `updated_at timestamptz` | `id` PK/FK to `auth.users(id)` with cascade delete; name length 2–100; status defaults to active; status index; email mirrored by Auth trigger. |
| `public.user_profiles` | `id uuid`, `user_id uuid`, `profile_picture text`, `preferred_language text`, `bio text`, `reporting_privacy reporting_privacy`, `created_at timestamptz`, `updated_at timestamptz` | `id` PK; unique `user_id` FK to `users(id)` with cascade delete; language is `en`/`hi`; bio maximum 500 characters; stored picture value is an owner-scoped Storage object path. |
| `public.user_roles` | `id uuid`, `user_id uuid`, `role platform_role`, `created_at timestamptz` | `id` PK; FK to `users(id)` with cascade delete; unique (`user_id`, `role`); index on `user_id`. |
| `public.clusters` | `id uuid`, `scope text`, `category text`, `label text`, `centroid_lat double precision`, `centroid_lng double precision`, `tag_set text[]`, `report_count integer`, `unique_contributor_count integer`, `status text`, `created_at timestamptz`, `updated_at timestamptz` | `id` PK; scope/category/status checks; nonnegative counters; paired and bounded coordinates; indexes on scope/category/date and GIN `tag_set`. |
| `public.reports` | `id uuid`, `contributor_id uuid`, `submitter_id uuid nullable`, `reporter_privacy reporting_privacy`, `scope text`, `transcript text`, `title text`, `summary text`, `category text`, `severity integer`, `severity_reason text`, `location_text text nullable`, `lat/lng double precision nullable`, `responsible_party text nullable`, `language text`, `tags/tag_set text[]`, `visibility text`, `consent boolean`, `cluster_id uuid nullable`, `created_at timestamptz` | `id` PK; `cluster_id` FK to `clusters(id)`; `submitter_id` FK to `users(id)` with `ON DELETE SET NULL`; category/scope, consent, visibility, content-length, severity, tags and coordinate checks; legacy unique (`cluster_id`, `contributor_id`) retained; partial unique index on (`cluster_id`, `submitter_id`) for signed-in reporters; indexes for cluster/date and submitter/date. |
| `public.solutions` | `id uuid`, `cluster_id uuid`, `proposed_by uuid nullable`, `expertise text`, `approach text`, `resources text`, `timeline text`, `impact text`, `status text`, `stage text`, `created_at timestamptz`, `updated_at timestamptz` | `id` PK; `cluster_id` FK to `clusters(id)`; `proposed_by` FK to `users(id)` with `ON DELETE SET NULL`; length/status/stage checks; indexes on cluster/date and proposer/date. |
| `public.voice_recordings` | `id uuid`, `user_id uuid`, `storage_path text`, `content_type text`, `file_size_bytes integer`, `duration_ms integer`, `created_at timestamptz` | `id` PK; `user_id` FK to `users(id)` with cascade delete; unique owner-scoped object path; supported audio MIME and 1–25 MiB size checks; index on owner/date. |

`contributor_id` is retained as a legacy pseudonymous identifier because
existing `seed.sql` rows use synthetic UUIDs that are not Auth users. New
submissions generated by the proposed RPC do not trust this client field.
`submitter_id` is the auth-linked owner for new records; deleting an account
nulls that relationship without deleting the report.

Relationships: one Auth user has one `users` row and one profile; a user has
many roles, reports, proposals, and recordings; one cluster has many reports
and proposals. Recording bytes live in the Supabase-managed Storage object
table under the private `voice-recordings` bucket.

## 3. Security / RLS design

- RLS is enabled on all seven app tables.
- Authenticated users can read their own identity, profile, roles, reports, and
  proposals. Administrators can read administrative records only while their
  account is active.
- Direct writes to identity/profile/role tables are revoked. Authenticated
  users update their own profile and non-admin roles through
  `update_my_profile`; `complete_my_registration` records terms acceptance and
  initial preferences. `admin_update_user` checks the active administrator
  from `auth.uid()` before changing another account. No public registration
  path can assign the Administrator role.
- Anonymous and authenticated clients can read only public cluster metadata
  columns; internal centroids and tag sets are not granted. Reports
  and solutions have no anonymous direct table access; private transcript data
  is only available to its owner or an active administrator.
- Report and solution writes are only through authenticated `SECURITY DEFINER`
  RPCs. They require an active account with recorded terms acceptance and
  obtain the actor from `auth.uid()`, not from a body-supplied
  contributor/proposer identifier. Public cluster detail is returned through a
  sanitized read RPC that omits contributor IDs, transcripts, and coordinates.
  Personal/business cluster detail and solution proposals are restricted to
  users who own a report in that cluster.
- Voice recording metadata is readable only by its active owner. Direct
  metadata writes are revoked; `register_my_voice_recording` derives `user_id`
  from `auth.uid()` and validates the object path, MIME type, size, and
  duration. The private Storage bucket permits a registered user to upload or
  retrieve only within their own UUID folder. Audio is not publicly readable.
- RPC execute rights are revoked from `PUBLIC`/`anon` for all writes. Only
  `rec_get_cluster(uuid)` is available to anonymous callers.
- `profile-pictures` remains a public-read bucket to match current
  `getPublicUrl()` usage. Uploads and mutations are restricted to the active
  authenticated user's UUID folder, image MIME types, and 2 MiB. Public profile-image visibility is
  an intentional tradeoff; private pictures would require signed URLs and a
  frontend change.
- `voice-recordings` is private, limited to 25 MiB, and restricted to browser
  recording audio MIME types. API retrieval requires the user's bearer token
  and returns no-store binary audio only after an owner-filtered metadata
  lookup.
- The legacy `schema.sql` grants anonymous execution of report and solution
  write RPCs and trusts caller-provided identities. The migration replaces
  those definitions and grants.

The `submitter_id` and `proposed_by` foreign keys are added `NOT VALID` when
upgrading the older schema. This preserves existing rows and enforces the
constraint for new writes. Validate them later after checking for orphaned
references; do not silently rewrite or delete existing data.

## 4. Next.js integration status

- Signup now uses Supabase Auth directly and does not auto-confirm email. The
  SSR callback exchanges confirmation/reset codes for cookie-backed sessions;
  confirmation completes profile, role, privacy, and accepted-terms records.
- Callback redirects remain path-relative so the callback host and its
  host-scoped session cookies stay aligned; the local PKCE email-confirmation
  flow was verified end to end.
- Login uses Auth password sign-in. Password recovery returns through the same
  callback and a dedicated password-update page. Supabase's allowed redirect
  URL list still needs the local/deployed `/auth/callback` URLs configured.
- Report and solution APIs require an active user with completed registration,
  forward that user's JWT to PostgREST RPCs, and never accept owner IDs from
  the browser. The report UI no longer creates a browser-local contributor UUID.
- Profile edits and administrative status/role changes use authenticated,
  database-side RPCs. Direct table writes to identity/profile/role tables are
  revoked; admin listing uses RLS under the administrator's JWT.
- Browser, server, proxy, and route clients use the schema types in
  `frontend/lib/database.types.ts`. Picture uploads store owner-scoped object
  paths; API and database validation enforce that ownership.
- Engine 02 captures original audio in `/capture`, sends the raw media body
  through the existing Next.js-to-FastAPI proxy, and stores the object and
  metadata under the authenticated Engine 01 user. `GET /api/recordings` and
  `GET /api/recordings/{id}/audio` return only the authenticated user's
  recordings. The Engine 03 handoff is a recording ID, content type, size,
  duration, timestamp, and authenticated audio endpoint; it includes no
  transcript or public Storage URL.
- Integration coverage is in `frontend/tests/supabase.integration.test.mjs`.
  It exercises Auth, registration, reports, cluster sanitization, solutions,
  profile updates, authorization, and RLS. It refuses non-loopback URLs and
  requires separate local test configuration.

## 5. Safe migration application

1. Do not paste the legacy `frontend/supabase/schema.sql` into the project.
2. Create/use a disposable local Supabase instance or a dedicated staging
   project. Back up staging data before migration.
3. Review the migration and inspect the existing schema, especially any
   pre-existing objects with the same names. The migration is additive and
   repeatable for the inspected legacy schema, but is not a substitute for
   reviewing an unknown production schema.
4. Apply only
   `frontend/supabase/migrations/20261128000000_whisperflow_application_schema.sql`
   to local/staging through the Supabase CLI migration workflow or SQL Editor.
   Do not execute it against production now.
5. Run the verification and account-isolation test matrix below in staging.
6. Before production approval, back up the database, run the migration on a
   staging clone, inspect data and logs, resolve any failed constraints, and
   schedule a reviewed production migration. Do not run `VALIDATE CONSTRAINT`
   until the preflight query confirms there are no orphaned rows.

Read-only FK preflight:

```sql
select count(*) as orphaned_report_submitters
from public.reports r
left join public.users u on u.id = r.submitter_id
where r.submitter_id is not null and u.id is null;

select count(*) as orphaned_solution_authors
from public.solutions s
left join public.users u on u.id = s.proposed_by
where s.proposed_by is not null and u.id is null;
```

Read-only check-constraint preflight for legacy rows:

```sql
select count(*) as invalid_report_metadata
from public.reports
where char_length(btrim(severity_reason)) not between 3 and 300
   or char_length(btrim(language)) not between 2 and 40;

select count(*) as invalid_solution_rows
from public.solutions
where status not in ('proposed', 'accepted', 'in_progress', 'completed', 'rejected')
   or stage not in ('discovered', 'matched', 'proposed', 'developed', 'security_review', 'delivered')
   or char_length(btrim(expertise)) not between 2 and 300
   or char_length(btrim(approach)) not between 5 and 2000
   or char_length(btrim(resources)) not between 2 and 1000
   or char_length(btrim(timeline)) not between 2 and 200
   or char_length(btrim(impact)) not between 5 and 1000;
```

After both counts are zero and the migration has been reviewed, constraints can
be validated explicitly. The migration also adds solution content/status and
report metadata checks as `NOT VALID` when upgrading an existing schema; inspect
legacy values and validate these before release:

```sql
alter table public.reports
  validate constraint reports_submitter_id_fkey;
alter table public.solutions
  validate constraint solutions_proposed_by_fkey;
alter table public.reports
  validate constraint reports_severity_reason_length;
alter table public.reports
  validate constraint reports_language_length;
alter table public.solutions
  validate constraint solutions_status_allowed;
alter table public.solutions
  validate constraint solutions_stage_allowed;
alter table public.solutions
  validate constraint solutions_expertise_length;
alter table public.solutions
  validate constraint solutions_approach_length;
alter table public.solutions
  validate constraint solutions_resources_length;
alter table public.solutions
  validate constraint solutions_timeline_length;
alter table public.solutions
  validate constraint solutions_impact_length;
```

## 6. Test plan and results

Run these checks only against local/staging with test accounts:

| Test | Expected result |
|---|---|
| Connectivity | Supabase client initializes; authenticated PostgREST query succeeds after migration and required grants. |
| Registration | New email creates one Auth user, one `users` row, one profile, and allowed non-admin roles; duplicate email is rejected; password never appears in app tables. |
| Login/session | Correct credentials establish an SSR cookie session; refresh preserves it; logout invalidates it. |
| Profile CRUD | User A can read/update allowed columns on A's profile; cannot change A's account status/email or any fields for B. |
| Role isolation | User A cannot read or alter B's roles and cannot insert `Administrator`; admin changes work only through verified active-admin server routes. |
| Report CRUD | Active authenticated user can submit through the RPC; submitted owner is `auth.uid()`; direct table writes and anonymous RPC writes fail. Owner can read own raw report; another user cannot. |
| Solution CRUD | Anonymous submission fails; active user proposal is tied to `auth.uid()`; another user cannot read it directly. |
| Public reads | Anonymous cluster-detail RPC returns only intended community fields and never transcript/contributor IDs/coordinates. |
| Storage | Public read matches documented profile-photo policy; voice recordings remain private; user A can upload/read only under A's UUID folder; unsupported MIME/oversized upload is rejected. |
| Voice capture | On local/staging, record actual microphone audio, cancel without upload, stop and preview, upload original bytes, retrieve and compare bytes, verify metadata owner, and verify user B receives 404 for user A's recording. |
| RLS state | Confirm `relrowsecurity` is true on all seven application tables and assert anon lacks recording/report/solution SELECT and write-RPC execute privileges. |

The read-only schema/privilege assertions are also prepared in
[`frontend/supabase/tests/security_smoke.sql`](../frontend/supabase/tests/security_smoke.sql).
Run it only against local/staging after applying the migration. User-to-user
isolation and login flows are covered by the two-account application tests; the
SQL smoke script itself does not impersonate Auth users.

**Executed results:** A clean `supabase db reset --no-seed`, repeat application
of the migration, and the RLS smoke script all passed against the disposable
local database. `npm test` passed all 13 tests with local-only URLs and keys;
TypeScript checking and the production build passed. Browser checks passed for
registration, the PKCE email-confirmation callback, profile setup, login,
logout, protected-route denial, and session/profile persistence after a
Next.js restart. No lint script or ESLint configuration is present. This
loopback-only verification did not query or change a hosted project. The
earlier report's read-only `PGRST205` probe against the configured project URL
was not repeated; see
[`FIRST_ENGINE_COMPLETION_REPORT.md`](./FIRST_ENGINE_COMPLETION_REPORT.md) for
the evidence and remaining steps.

The Engine 02 migration and code are not included in those historical results.
This environment has no local Supabase/Docker service, and the available
frontend Supabase URL is non-loopback, so no remote project was contacted.
Physical microphone capture, Supabase upload/storage, and retrieval remain
unverified here; Engine 02 must not be declared complete until the voice
capture test row above passes against local or reviewed staging.

## 7. Known limitations / potential bugs

- Guest report and solution submission is intentionally disabled; users must
  sign in. Deploy the application integration and migration together.
- The Auth trigger requires an email and a valid full name. The current UI is
  email-only; phone/social Auth would need a defined profile-completion flow.
- Existing seeded reports retain their synthetic `contributor_id`; they are not
  linked to real users. The migration intentionally leaves them intact.
- `reporter_privacy` records the submitter's preference at report time, but the
  current cluster RPC does not publish identities even for `public`. Public
  profile display needs an explicit presentation/consent design before adding
  author fields to a public response.
- There is no solution-list/read API, lifecycle update API, moderation/audit
  log, or rate limiting in the current app. The schema does not invent these
  features.
- The legacy seed contains synthetic contributor UUIDs; it should be used only
  as sample content and does not prove authenticated ownership/RLS.
- Local PostgreSQL/Supabase execution verified the migration, RLS assertions,
  Storage policy behavior, and PostgREST-backed application tests. A hosted
  staging clone and production remain unverified and require separate review.

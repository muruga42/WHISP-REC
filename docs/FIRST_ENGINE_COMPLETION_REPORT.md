# WhisperFlow First Engine Completion Report

## Status

**Local integration verified.** The application schema, authentication, RLS,
Storage policy, and application flows were tested against a disposable
loopback-only Supabase stack. No hosted or production SQL or migration was
executed, no hosted project was changed, and nothing was deployed. An earlier
architecture note recorded a read-only `PGRST205` probe against the configured
project URL; that endpoint was not contacted during this local verification.

## 1. Existing architecture

- `frontend/` is the active Next.js 16 App Router application. It contains the
  browser UI, API route handlers, Supabase clients, and typed database model.
- `backend/` and `ai-service/` remain health-check-only scaffolds; they are not
  used for the current application's database access.
- Authentication is Supabase Auth. Browser and server clients use
  `@supabase/ssr`; `frontend/proxy.ts` refreshes sessions and protects dashboard,
  admin, and profile routes.
- Reports and solutions are submitted through authenticated database RPCs.
  Their ownership is derived from the verified Auth UID, not a browser-local
  UUID or a caller-supplied owner ID.
- Profile photos use the Supabase Storage `profile-pictures` bucket.

The schema inventory, relationships, constraints, indexes, and detailed RLS
design are documented in
[`SUPABASE_DATABASE_ARCHITECTURE.md`](./SUPABASE_DATABASE_ARCHITECTURE.md).

## 2. Database model and relationships

The migration adds six application tables; Supabase-managed `auth.users` remains
the authentication source of truth:

| Table | Purpose and relationship |
|---|---|
| `users` | App identity/account status and accepted-terms timestamp; one-to-one FK to `auth.users`. |
| `user_profiles` | Profile preferences and picture path; one-to-one FK to `users`. |
| `user_roles` | Allowed platform roles; many-to-one FK to `users`, unique per user and role. |
| `clusters` | Grouped report metadata and aggregates. |
| `reports` | User-submitted reports; references a cluster and optionally the authenticated submitter. |
| `solutions` | Proposals for a cluster; optionally references the authenticated proposer. |

One user may have multiple roles, reports, and solutions. One cluster may have
multiple reports and solutions. The legacy pseudonymous `contributor_id` stays
for existing seeded records; new authenticated ownership uses `submitter_id`.
Storage objects are Supabase-managed and are not an additional app table.

## 3. Security design

- RLS is enabled on all six application tables.
- Identity, profile, and role changes are constrained to the authenticated
  owner or an active administrator through database functions.
- Report and solution writes use restricted RPCs that derive ownership from
  `auth.uid()`. Anonymous writes and direct table writes are denied.
- Cluster responses are sanitized; private report content, contributor IDs,
  internal centroids, and tag sets are not exposed through public reads.
- The `profile-pictures` bucket allows public reads to match the current
  `getPublicUrl()` UI, while uploads and mutations are restricted to the active
  user's UUID folder and image constraints.
- No service-role key is used by frontend code. Test-only service credentials
  were supplied only to local test processes and were not printed or committed.

## 4. Migration and security smoke test

- Migration:
  [`frontend/supabase/migrations/20261128000000_whisperflow_application_schema.sql`](../frontend/supabase/migrations/20261128000000_whisperflow_application_schema.sql)
- SQL assertions:
  [`frontend/supabase/tests/security_smoke.sql`](../frontend/supabase/tests/security_smoke.sql)
- Local Supabase configuration:
  [`frontend/supabase/config.jsonc`](../frontend/supabase/config.jsonc)

The migration was applied by a clean local `supabase db reset --no-seed`, then
reapplied to the same disposable local database. The security smoke SQL passed
after both runs. A multi-statement attempt through `supabase db query` was
rejected because that command accepts one prepared statement; repeatability was
instead verified with `psql` inside the local database container. This was a
local CLI limitation, not a migration syntax failure.

The local Supabase Auth email-confirmation setting and callback allow-list are
configured for loopback development only. No production configuration was
changed.

## 5. Application integration and fixes

- Registration, login, logout, confirmation, recovery, and password-update
  flows use Supabase Auth.
- Email confirmation exchanges the PKCE code for a cookie-backed SSR session.
  Callback redirects are path-relative to preserve the callback host and its
  host-scoped session cookies.
- Profiles, roles, reports, clusters, and solutions use the generated
  `frontend/lib/database.types.ts` definitions and authenticated API routes.
- The dashboard redirects unauthenticated users from an effect rather than
  during render; logout errors are surfaced to the user.
- Registration/profile completion and administrative role/status changes use
  authenticated server routes and database authorization.

Key implementation files include
[`frontend/app/auth/callback/route.ts`](../frontend/app/auth/callback/route.ts),
[`frontend/proxy.ts`](../frontend/proxy.ts),
[`frontend/lib/supabase-browser.ts`](../frontend/lib/supabase-browser.ts),
[`frontend/lib/supabase-server.ts`](../frontend/lib/supabase-server.ts),
and [`frontend/tests/supabase.integration.test.mjs`](../frontend/tests/supabase.integration.test.mjs).

## 6. Verification results

| Check | Result |
|---|---|
| Migration clean reset and repeat application | **PASS**, disposable local database only |
| RLS/security smoke SQL | **PASS** |
| Auth, registration, identity, ownership, reports, clusters, solutions, constraints, admin authorization, and Storage integration suite | **PASS**, 13 tests; 0 failed, 0 skipped |
| Browser registration and actual local email-confirmation/PKCE callback | **PASS**; callback set cookies and reached profile setup on the same loopback host |
| Authenticated dashboard after confirmation | **PASS** |
| Login/logout, protected-route denial, and profile/session persistence after restarting Next.js | **PASS** |
| `npm run typecheck` | **PASS** |
| `npm run build` | **PASS** |
| Lint | Not configured; no lint script or ESLint configuration is present |
| Hosted connectivity in this verification, hosted migration, and deployment | **Not performed**; no hosted SQL or deployment |

Local test accounts created for browser verification were deleted after testing.
Integration tests also clean up their own users and rows. `.env.local` was not
modified or printed; local-only test variables were injected from the local
Supabase CLI process environment without printing their values.

The full optional local Supabase stack (Studio, Edge Runtime, Logflare,
Vector/Postgres Meta, ImageProxy, and Pooler) could not be started reliably
because of container-registry DNS failures. The required local database, Auth,
REST, Storage, and mail catcher services were available and exercised.

## 7. Remaining limitations and review items

- The hosted staging and production schemas have not been inspected or migrated.
  Review actual existing data and run the documented foreign-key and legacy
  constraint preflights before validating `NOT VALID` constraints.
- The legacy `schema.sql` remains unsafe for the new contract; do not run it
  after this migration. Use the ordered migration instead.
- Guest report/solution submission, solution listing/lifecycle APIs, moderation
  audit logging, and application-level rate limiting are not implemented.
- Profile pictures are publicly readable by design; change to signed URLs and
  private storage only with a coordinated UI and policy change.
- Existing seeded reports retain synthetic contributor IDs and are not evidence
  of authenticated ownership.
- Hosted Supabase Auth redirect URLs and a production email provider must be
  configured and verified separately before deployment.

## 8. Safe migration instructions

1. Keep the migration unapplied to production until a separate review and
   explicit approval. Back up any staging database and verify the project ref.
2. Use a disposable local database for repeatable development checks. From
   `frontend/`, `npx supabase start` starts the local stack and
   `npx supabase db reset --no-seed` rebuilds that local database from the
   migration history; reset is destructive to that local database only.
3. For a hosted **staging** project, first inspect the current schema and data,
   back it up, and verify that the CLI is linked to the staging project. Review
   `npx supabase migration list --linked` and `npx supabase db push --dry-run`
   before applying anything.
4. Apply only the reviewed migration to staging, then run
   `frontend/supabase/tests/security_smoke.sql`, the two-account application
   tests, and the documented legacy-data preflights.
5. Do not run `supabase db push` against production without explicit approval,
   a tested staging result, a backup, and a reviewed deployment plan.

## 9. Final assessment

The First Engine's local Supabase integration and security checks are complete
for the inspected application scope. Production readiness is **not** asserted:
hosted schema compatibility, migration approval, hosted Auth/email settings,
and deployment remain separate, explicitly gated work.

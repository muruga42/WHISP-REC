# WhisperFlow First Engine Final Engineering Audit

**Audit date:** 2026-11-28  
**Scope:** Next.js First Engine and its Supabase schema, RLS, RPCs, Storage, and integration tests.  
**Production status:** No production SQL or migration was executed, and nothing was deployed. The audit migration was applied only to the loopback local Supabase stack; no database reset was performed.

## Executive summary

No unresolved critical or high-severity database authorization defect was found in the locally verified implementation. Three confirmed issues were fixed in an additive follow-up migration and covered by regression tests:

1. The registration RPC could overwrite an existing profile when called again.
2. The database admin RPC could suspend or disable its own administrator even though the API rejected that request.
3. Direct report-RPC calls could bypass the API's location and responsible-party length limits.

The local integration suite, application typecheck/build, SQL smoke checks, and public-schema lint passed. Residual concerns remain around client identity-load recovery, rate limiting for the public paid AI endpoint, and validation of legacy rows by the new `NOT VALID` constraints. Confirmation-email delivery and PKCE callback were not exercised in this audit run.

## Existing architecture and data model

The Next.js 16 App Router app in `frontend/` owns the current UI and Supabase integration. `backend/` and `ai-service/` are documented as health-check scaffolds and are not the current database access path. Browser/server access uses Supabase SSR clients, with `proxy.ts` refreshing cookies and protecting dashboard, admin, and profile pages.

Supabase Auth `auth.users` is the identity source. The application schema contains six app-owned tables:

| Table | Purpose and relationships |
|---|---|
| `users` | One-to-one with `auth.users`; account status, email mirror, terms acceptance, and display name. Auth deletion cascades. |
| `user_profiles` | One-to-one with `users`; profile photo path, bio, language, and report privacy. User deletion cascades. |
| `user_roles` | Many-to-one with `users`; unique role per user. User deletion cascades. |
| `clusters` | Grouped report metadata, counters, tags, and public-cluster coordinates. |
| `reports` | Report content tied to a cluster; `submitter_id` optionally references `users` with `ON DELETE SET NULL`. Legacy `contributor_id` remains pseudonymous and is not the authenticated owner. |
| `solutions` | Proposal tied to a cluster; `proposed_by` optionally references `users` with `ON DELETE SET NULL`. |

The migration defines the allowed role, status, scope, category, visibility, solution-stage, content-length, consent, coordinate, and tag constraints. It creates indexes for user status/roles, cluster scope/category/time and tag search, report cluster/submitter access, and solution cluster/proposer access. Auth triggers create and synchronize the app identity/profile, while timestamp triggers maintain `updated_at` on mutable tables.

Schema and relationship definitions are in [the application migration](../frontend/supabase/migrations/20261128000000_whisperflow_application_schema.sql). Audit hardening is in [the follow-up migration](../frontend/supabase/migrations/20261128013304_first_engine_audit_hardening.sql).

## Audit results

| Area | Result and evidence |
|---|---|
| Identity consistency | **PASS locally.** Server identity is resolved with `auth.getUser()` and database rows are queried using that user's UUID. Report and solution RPCs derive ownership from `auth.uid()`. |
| Authentication security | **PASS with a recovery caveat.** Authenticated API calls validate the bearer token; service-role credentials are not used in frontend routes. Signup requires confirmation in local config. |
| Session lifecycle | **PARTIAL.** SSR cookies are refreshed in `proxy.ts` and protected routes call `getUser()`. The client `useIdentity` loader has no `try/finally` or request-order guard; rejected requests can leave loading stuck, and overlapping auth-event requests can apply stale identity. |
| Role-based access | **PASS after local fix.** Self-assignment excludes `Administrator`; admin changes require an active administrator. Direct RPC self-suspension is now rejected and regression-tested. |
| Permission enforcement | **PASS locally.** Direct table writes to identity/profile/roles/reports/solutions are revoked; authorized changes use owner/admin RPCs. Anonymous report and solution writes are not granted. |
| Profile and user integrity | **PASS locally with legacy-data caveat.** Auth creation and profile updates are transactional. Repeated registration no longer resets saved profile values. The local orphan-reference check returned zero. |
| PostgreSQL schema | **PASS for current local schema.** Expected six application tables, constraints, indexes, update triggers, and auth triggers are present. New report text constraints enforce new writes but remain `NOT VALID` for historical rows. |
| Foreign keys | **PASS locally.** Local checks found zero orphaned profile, role, report-submitter, or solution-proposer references. The report and solution ownership foreign keys were validated in the local database. |
| RLS | **PASS locally.** RLS is enabled on all six application tables. The local policy inventory contains owner/admin identity policies, public-only direct cluster reads, owner/admin report and solution reads, and four bucket-specific Storage policies. Direct cross-user reads/writes are covered by integration tests. |
| RPC authorization | **PASS after local fix.** Identity RPCs require authenticated execution; report/solution writes require a registered active user; admin RPC checks active administrator identity. Public cluster lookup returns sanitized data. |
| Storage security | **PASS for the declared public-photo design.** `profile-pictures` is public-read, limited to JPEG/PNG/WebP and 2 MiB; mutations require an active authenticated user and their UUID folder. The integration test verifies public read and cross-user write denial. Treat uploaded images as public. |
| API authorization | **PASS for database operations; rate-limit gap remains.** Profile, admin, report, cluster, and solution handlers use validated identity/ownership. `/api/structure` is intentionally callable without authentication and invokes a paid Anthropic API, but has no application-level rate limiter. |
| Cross-user isolation | **PASS locally.** Integration tests cover foreign identity/profile/role reads, report/solution reads and writes, private clusters, and Storage mutation attempts. |
| Registration and email confirmation | **PARTIAL.** Registration and login were exercised. Auth confirmation is enabled and the PKCE callback exchanges codes and completes registration, but this audit run did not retrieve a confirmation email or execute the real email-link callback. The prior completion report records that separate local browser test as historical evidence only. |
| Transaction consistency | **PASS for tested paths.** Failed Auth-trigger creation leaves no app user or Auth user; report/cluster and solution writes occur through single database RPC transactions; admin status/role changes are in one RPC transaction. |
| Error handling and recovery | **PARTIAL.** API/database failures are generally surfaced as explicit HTTP errors and logged. Client identity loading lacks rejection recovery as noted above. |
| Integration test coverage | **PASS for the exercised local paths; gaps remain.** The current suite covers Auth, ownership, RLS, reports, clusters, solutions, constraints, admin access, and Storage. It does not automate the real confirmation-email callback or client hook race/error scenarios. |

## Confirmed findings and local fixes

### Fixed in the audit follow-up migration

- **Medium — administrator could self-suspend through direct RPC.** The API blocked self-suspension, but `admin_update_user` did not. The follow-up migration rejects self-suspend/disable at the database boundary. A direct RPC regression test verifies SQLSTATE `42501` and that the account stays active.
- **Medium — repeat registration erased profile fields.** `complete_my_registration` always reset bio, language, photo, privacy, name, and roles. It now locks the user row and performs initial profile completion only while terms acceptance is pending. A regression test retries registration after profile changes and verifies the saved values remain.
- **Medium — direct report RPC bypassed text limits.** The API limited `location_text` to 160 characters and `responsible_party` to 120, but the database did not. Additive `NOT VALID` check constraints now enforce those bounds on new/updated rows. Direct-RPC regression tests verify both rejected cases.
- **Low — password-reset handler initialized its browser client outside its `try` and then initialized it again inside.** Removed the redundant construction so initialization errors are caught by the handler's existing error path.

## Remaining risks and required follow-up

1. **Medium — client session recovery.** Add cancellation/request sequencing and explicit error/retry state to `useIdentity`; test fetch rejection and overlapping auth events. No identity-mismatch exploit was demonstrated, but the current loading/state behavior is unreliable during network failures.
2. **Medium — paid public AI endpoint.** `/api/structure` accepts unauthenticated requests and invokes Anthropic with no shared rate/usage limit. Keep the guest drafting behavior if required, but add an edge/API-gateway rate limit, quota, and abuse monitoring before exposing it broadly.
3. **Medium — legacy-row validation.** The two new report length constraints are `NOT VALID` to preserve existing data and avoid a blocking migration scan. A read-only local check found zero violating rows, but hosted/staging historical rows were not inspected. Preflight those rows and validate both constraints before treating all historical data as compliant.
4. **Low — email confirmation coverage.** Add an automated Mailpit-to-callback test that follows a real confirmation link and verifies PKCE session cookies, registration completion, and the final redirect.
5. **Operational warning — legacy bootstrap SQL.** Do not apply `frontend/supabase/schema.sql` after the hardened migration; it contains older anonymous write-RPC grants. The migration history, not that legacy bootstrap file, is the supported schema path.
6. **Public profile photos.** Public reads are intentional for current `getPublicUrl()` usage. Use private storage and signed URLs if photos may contain sensitive content.

## Test evidence

All deliberate database targets and integration-test URLs below used loopback
services. One production-mode application test may have made a read-only Auth
verification request to the endpoint compiled from `.env.local`, as described
below. No hosted database migration or production SQL ran.

| Check | Result |
|---|---|
| `npm test` against `http://127.0.0.1:3000` and local Supabase | **PASS:** 15 tests, 15 passed, 0 failed, 0 skipped. Coverage includes Auth-trigger rollback, profile ownership, registration retry preservation, login, anonymous/invalid/expired sessions, direct report-RPC bounds, report ownership and sanitization, private-cluster and solution authorization, identity-table RLS, database constraints, Storage, and admin authorization/self-suspension. See [integration tests](../frontend/tests/supabase.integration.test.mjs). |
| Read-only `security_smoke.sql` via local PostgreSQL | **PASS:** RLS on all six tables, expected table/function grants, and both report text constraints present. See [security smoke SQL](../frontend/supabase/tests/security_smoke.sql). |
| Local RLS policy inventory | **PASS:** one expected policy per app table and the four bucket-specific Storage policies; no unexpected permissive policy was present in the local schema. |
| Local referential/data check | **PASS:** zero orphaned user-profile, user-role, report-submitter, or solution-proposer references; zero report rows currently violate the new text bounds; zero test Auth accounts remained after suite cleanup. The report constraints remain `NOT VALID`. |
| `npm run typecheck` | **PASS:** `tsc --noEmit`. |
| `npm run build` | **PASS:** optimized Next.js production build and integrated TypeScript check. |
| `supabase db lint --schema public --fail-on error` | **PASS:** no public-schema errors. |
| `supabase db lint --schema public,storage --fail-on error` | **NOT CLEAN:** Supabase-managed `storage.search` and `storage.list_objects_with_delimiter` produced dynamic-SQL/record-analysis errors. Public schema lint passed; no Storage function was changed. |
| Frontend lint | **Not configured:** there is no lint script in `frontend/package.json`. |
| Email-link/PKCE browser flow | **Not rerun in this audit.** Prior completion report documents a local browser pass; it is not counted as current-run evidence. |

One initial integration attempt used a production-mode Next build created while `.env.local` was present. Because the public Supabase variables are resolved at build time, the registration request may have made a read-only Auth identity-verification call to the configured endpoint and returned HTTP 401 before reaching the registration RPC. No hosted SQL, migration, deployment, or write was performed. The app was restarted in development mode with loopback-only configuration, and the full integration suite then passed. Set build-time environment values deliberately when testing local production builds.

## Safe local migration procedure

The audit migration has already been applied to the local `whisperflow-local` stack and appears in its local migration history. To apply pending migrations to a local stack later, run from `frontend/`:

```powershell
npx supabase migration up
```

Confirm the target is local loopback first. Do not use `--remote` for this audit. Before any hosted change, review and back up the target, inspect legacy rows against the `NOT VALID` constraints, and obtain explicit approval. This report does not authorize or claim production readiness.

## Final verdict

**CONDITIONAL PASS: Minor issues remain.**

This verdict applies only to the audited local staging implementation. It is not a production-readiness statement.

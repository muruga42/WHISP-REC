# Multi-stakeholder identity and access

## Existing authentication

Supabase Auth remains the identity provider. Existing JWT validation, profile
completion, report confirmation, public discovery, private recordings, speech
transcripts, and solution submissions are unchanged. The application backend
uses the caller's bearer token and publishable key; no service-role key is used
for user requests.

## Capabilities and organization accounts

An individual account may declare any combination of `citizen`,
`individual_solver`, `developer`, `researcher`, and `student`. These are
self-declared profile labels, not credentials or authorization grants.
Administrator access continues to require the existing protected
`Administrator` role. Citizen is the default for new accounts and is backfilled
for existing accounts; existing Student and Developer labels are retained as
additional capabilities. An old `NGO` profile label does not create or verify
an organization.

NGO, government, and company accounts are organization profiles with
authenticated memberships. Creating a profile gives its creator the `owner`
membership and leaves the organization `unverified`. An owner or organization
admin can request review. Only an active platform administrator, who is not a
member or creator of the organization, can mark a pending request `verified`
or `rejected`, and each decision requires a review note. No identity is
automatically verified.

The current UI supports profile creation, owner membership, and manual
verification review. Organization invitations, member administration, evidence
document collection, and external registry checks are not implemented.
Verification is an administrative workflow, not proof of legal identity.

## Access controls and audit

The additive migration
[`20261128150000_multi_stakeholder_identity.sql`](../frontend/supabase/migrations/20261128150000_multi_stakeholder_identity.sql)
creates capability, organization, membership, and audit tables. RLS is enabled
on each table. Users can read their own capabilities and memberships and
organizations they belong to; administrators can review the verification
queue. Anonymous callers cannot read identity or organization records.
Application writes go through authenticated, ownership-checking RPCs; direct
table writes are not granted. Public challenge discovery remains available
through its separate public-only RPC.

The append-only audit log records role and capability changes, account status
and profile changes, organization creation/updates, membership changes, and
verification status decisions. Only active administrators can read it; the
application roles cannot directly insert, update, or delete audit rows.

## API contract

- `PATCH /v1/profile` optionally accepts a `capabilities` array alongside the
  existing profile fields.
- `GET /v1/organizations` returns organizations linked to the authenticated
  user.
- `POST /v1/organizations` creates a profile from `name`,
  `organizationType` (`ngo`, `government`, or `company`), `description`,
  optional HTTPS `website`, and `region`.
- `POST /v1/organizations/{id}/verification` requests manual review.
- `GET /v1/admin/organizations` lists pending requests for active
  administrators.
- `POST /v1/admin/organizations/{id}/verification` accepts `decision`
  (`verified` or `rejected`) and a required `note`.

All organization responses are authenticated and sent with `Cache-Control:
no-store`. The identity and access flows use PostgreSQL RLS and the caller's
JWT; authorization is not based on client-selected capability labels.

## Local verification

Apply the migration only to an isolated local or reviewed staging Supabase
project. Do not reset a database. The security smoke script checks RLS,
privileges, and RPC grants; `frontend/tests/identity.integration.test.mjs`
requires explicitly supplied local-only test keys and a loopback backend.

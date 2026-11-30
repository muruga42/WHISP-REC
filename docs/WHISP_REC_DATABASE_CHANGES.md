# WHISP REC Database Changes

## Additive migration

`frontend/supabase/migrations/20261129120000_v2_prototype_integration.sql`

## Report fields

- `subcategory`
- `required_skills`
- `industry`
- `problem_status`
- `missing_information`
- `occurrence_at`

## Solution fields

- `implementation_notes`
- `implementation_evidence`
- `provider_type`
- `organization_id`

## New tables

- `provider_authorizations`
- `solution_status_history`

## Replaced/protected RPC behavior

- Public report listing now requires `scope = public`.
- Report detail lookup includes V2 classification fields.
- Public report solution submission requires approved organization provider authorization.
- Provider authorization submission/review RPCs validate administrator or organization membership roles.
- Provider match RPC returns approved scope/category/skill matches.

## Migration status

The migration was created but not applied during this implementation turn. Docker Desktop was unavailable, and no hosted or production database was contacted.

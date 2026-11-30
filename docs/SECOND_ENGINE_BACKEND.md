# Second Engine: FastAPI backend APIs

The backend now serves the database-backed API operations behind the existing
Next.js routes. Browser-facing URLs and response shapes remain unchanged.

## Route mapping

| Existing Next.js route | FastAPI route |
| --- | --- |
| `GET /api/identity` | `GET /v1/identity` |
| `POST /api/auth/register` | `POST /v1/auth/register` |
| `PATCH /api/profile` | `PATCH /v1/profile` |
| `GET /api/admin/users` | `GET /v1/admin/users` |
| `PATCH /api/admin/users` | `PATCH /v1/admin/users` |
| `POST /api/reports` | `POST /v1/reports` |
| `POST /api/solutions` | `POST /v1/solutions` |
| `GET /api/clusters/{id}` | `GET /v1/clusters/{id}` |
| `GET /api/recordings` | `GET /v1/recordings` |
| `POST /api/recordings` | `POST /v1/recordings` |
| `GET /api/recordings/{id}/audio` | `GET /v1/recordings/{id}/audio` |

`/api/structure` remains in Next.js and continues to call the server-side AI
provider. Browser Supabase Auth and the profile-picture Storage upload remain
direct Supabase operations under their existing client-side policies.

## Engine 02 voice capture

The authenticated `/capture` page records original microphone audio with the
browser `MediaRecorder`, offers local preview and cancel/discard, and uploads
the unchanged audio bytes through the Next.js proxy. Uploads require an active,
registered Engine 01 user and accept `audio/webm`, `audio/ogg`, `audio/mp4`, or
`audio/wav` up to 25 MiB. The additive
`20261128020000_voice_capture_engine.sql` migration creates the private
`voice-recordings` bucket, owner-scoped Storage policies, `voice_recordings`
metadata, and an authenticated metadata-registration RPC. Apply it only to a
disposable local database or reviewed staging project after the existing
application schema migration.

The Engine 03 handoff is the recording object returned by upload and list:

```json
{
  "recording_id": "UUID",
  "content_type": "audio/webm",
  "size_bytes": 2048,
  "duration_ms": 4300,
  "created_at": "ISO-8601 timestamp",
  "audio_url": "/v1/recordings/UUID/audio"
}
```

Engine 03 retrieves original bytes with `GET /v1/recordings/{id}/audio` and
the same user's `Authorization: Bearer <Supabase access token>`. The backend
filters metadata by the authenticated user and the private Storage policy
checks the user's UUID folder. The response is binary audio with its original
content type and `Cache-Control: private, no-store`; no signed public URL,
transcript, or client-supplied owner ID is part of the handoff contract.
Canceling or discarding a local preview does not upload it.

This implementation has not been validated against a local Supabase instance
or a physical microphone. Do not treat Engine 02 as verified until the
local/staging migration, real recording, upload, private storage, and
cross-account retrieval checks have passed.

## Engine 03 consumer

Engine 03 retrieves source audio through the authenticated
`GET /v1/recordings/{recording_id}/audio` route using the requesting Engine 01
user's bearer token. It must not read the Storage bucket directly or accept a
client-supplied owner ID. Speech processing and transcript versioning are
documented in [Engine 03 — Speech Intelligence](./ENGINE_03_SPEECH_INTELLIGENCE.md).

## Authentication and database security

- Private endpoints require a Supabase access token in the `Authorization:
  Bearer` header. FastAPI verifies it with Supabase Auth before using it.
- Supabase REST and RPC calls use the configured publishable key and forward
  the verified caller's JWT. The service-role key is neither required nor
  supported by this integration.
- Report, solution, profile, registration, and administrator writes continue
  through the existing restricted database RPCs. The database derives the
  owner from `auth.uid()` and applies its grants/RLS.
- The cluster lookup accepts anonymous access as before; private cluster
  visibility remains enforced by the existing RPC and database policies.
- The Next.js proxy forwards only the authorization and content-type headers,
  does not expose the backend URL to browser code, and disables response
  caching.

## Configuration

For Docker Compose, copy `backend/.env.example` to the repository-root `.env`
and set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. Compose passes these
values to FastAPI and sets the internal Next.js target to
`http://backend:8000`.

For a host-run Next.js dev server, set
`BACKEND_API_URL=http://127.0.0.1:8000` in `frontend/.env.local.example` copied
to `frontend/.env.local`. Start FastAPI from `backend/` with the same
`SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` environment values. Do not use a
service-role key.

## Local checks

From PowerShell:

```powershell
cd backend
python -m pip install -r requirements-dev.txt
python -m unittest discover -s tests -v
cd ..
```

The backend tests use a fake Supabase gateway and do not contact hosted
Supabase or apply migrations. The frontend can be checked with:

```powershell
cd frontend
npm run typecheck
npm test
npm run build
```

No hosted database connectivity or production deployment is asserted by these
local checks. A deployed FastAPI service and a private, correctly configured
`BACKEND_API_URL` are still required before deploying the frontend.

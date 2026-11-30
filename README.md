# REC

REC lets people describe a problem by speaking or typing. AI can suggest a
structured report; when no AI provider is configured, the submitter can create
a clearly labelled manual report instead. The person reviews it, chooses
whether it is private or community-visible, gives consent, and submits it.
Similar public reports are grouped into challenges that can be discovered and
answered with solution proposals.

The app is a Next.js App Router application with TypeScript, Tailwind CSS,
Supabase Postgres, and a server-side Anthropic integration.

Individual accounts can declare multiple participation capabilities. NGO,
government, and company profiles use a separate membership and manual
verification workflow; capability labels do not grant administrative access.
See the [identity and access contract](./docs/MULTI_STAKEHOLDER_IDENTITY.md).

## Requirements

- Node.js 20.9 or newer (Node 22 recommended) and npm, or Docker Desktop.
- A Supabase project.
- An Anthropic API key for report structuring.

## Configure Supabase

1. Create a Supabase development project.
2. Review and apply the ordered migrations in
   [`frontend/supabase/migrations/`](./frontend/supabase/migrations/) to local
   or staging first. See the
   [database architecture and test plan](./docs/SUPABASE_DATABASE_ARCHITECTURE.md).
3. Do not apply the legacy
   [`frontend/supabase/schema.sql`](./frontend/supabase/schema.sql) after the
   migration; it predates the secure authenticated write-RPC contract.
4. Run [`frontend/supabase/seed.sql`](./frontend/supabase/seed.sql) only in a
   disposable development environment if sample content is needed.
5. Copy `frontend/.env.local.example` to `frontend/.env.local` and set
   `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
   `ANTHROPIC_API_KEY`, and `BACKEND_API_URL=http://127.0.0.1:8000` for
   host-run development. The frontend does not need a service-role key.
6. Copy `backend/.env.example` to the repository-root `.env` and set
   `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` to the same Supabase project
   URL and publishable key. This root `.env` is ignored by Git; never put a
   service-role key in it.
7. Add the local and deployed `/auth/callback` URLs to Supabase Auth's allowed
   redirect URLs. Keep `ANTHROPIC_API_KEY` server-only.

Do not apply a database migration to production without explicit review and
approval.

## Run locally

Start FastAPI in one PowerShell terminal:

```powershell
cd backend
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --reload --port 8000 --env-file ..\.env
```

In a second terminal, start Next.js:

```powershell
cd frontend
npm ci
npm run dev
npm run typecheck
npm test
```

Open <http://localhost:3000>. The landing page links to challenge discovery
and `/speak`; discovery shows public challenge summaries and filters backed by
the local database. The Next.js database routes preserve their
browser-facing URLs and proxy to FastAPI. Host-run development uses
`http://127.0.0.1:8000`; Docker Compose uses `http://backend:8000`.
`/api/structure` remains in Next.js and requires a server-side Anthropic key
for AI suggestions. The manual report form is available without that key.
The shared `/speak` voice engine records locally, supports pause/resume and
preview, and uses browser speech recognition where available; text entry is
always available. Audio is not uploaded unless the person explicitly chooses
secure transcription, which stores it privately through Engine 02 and invokes
the authenticated Engine 03 speech endpoint. Browser speech-recognition
support varies by language and browser. Private original-audio recording is
also available separately at `/capture`. AI report understanding requires the
server-only `ANTHROPIC_API_KEY`; speech-provider integration details are in the
[central voice engine contract](./docs/CENTRAL_VOICE_ENGINE.md). See the
[global problem-solving prototype notes](./docs/GLOBAL_PROBLEM_PROTOTYPE.md)
for implemented flows and limitations.
The Supabase integration test is skipped unless local Supabase and app URLs,
publishable/service test keys, and an isolated local database are explicitly
provided through `SUPABASE_TEST_URL`, `SUPABASE_TEST_PUBLISHABLE_KEY`,
`SUPABASE_TEST_SERVICE_ROLE_KEY`, and `WHISPERFLOW_TEST_APP_URL`. The test
rejects non-loopback hosts and never reads `.env.local`.

## Run with Docker

From the project root:

```powershell
docker compose up --build
```

The frontend is available at <http://localhost:3000>. The `frontend` folder is
bind-mounted in development, including `.env.local` when it exists. To stop:

```powershell
docker compose down
```

## Reporting and privacy behavior

- No report is sent to Supabase until the person confirms it, chooses
  `Private` or `Community`, and checks the consent box.
- Public reports require an area name. Device coordinates are optional and
  requested only when the person taps the location button; they enable
  two-kilometre clustering. Without coordinates a public report starts a new
  cluster.
- Personal and business reports have no location field and cluster by at least
  two shared tags in the same scope and category.
- Cluster selection and submission run atomically in a restricted database
  function; candidate centroids and tag sets are never returned by a public RPC.
- Private reports contribute to anonymous cluster counts but are never
  returned in the related-report list. Community reports are listed without
  contributor names.
- Report and solution writes require an active Supabase Auth session. Their
  owner IDs are derived from the verified JWT in database RPCs; the browser
  does not send ownership UUIDs.
- Submitted solutions are always `proposed` at the `discovered` stage. REC
  never marks a solution verified or delivered automatically.

## Project layout

- `frontend/app/` — App Router screens and API route handlers.
- `frontend/messages/` — English and Hindi UI text.
- `frontend/lib/categories.ts` — fixed category IDs for each problem scope.
- `frontend/supabase/` — schema and sample seed data.
- `backend/` — authenticated FastAPI API surface; Supabase calls use a
  publishable key plus the caller's JWT so PostgreSQL RLS remains authoritative.
- `ai-service/` — unused scaffold; report structuring remains in Next.js.

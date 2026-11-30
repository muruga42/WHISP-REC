# Global problem-solving prototype

The current prototype demonstrates a practical first loop:

1. A person speaks or types a challenge at `/speak`.
2. Server-side AI can suggest a structure when `ANTHROPIC_API_KEY` is configured.
   Otherwise, the submitter can complete a clearly labelled manual form.
3. The submitter reviews the transcript and report, chooses private or
   community visibility, and confirms consent before saving.
4. Related public reports become a challenge. `/discover` lists public
   challenges with text/category filters and pagination.
5. Visitors can open a challenge community or submit a solution proposal.
   Proposals remain `proposed`; the platform does not claim delivery or
   verification.
6. `/capture` separately records and stores private original audio through
   Engine 02. It is not automatically attached to a report draft.

The discovery API is `GET /v1/clusters?q=&category=&limit=&offset=`. It returns
public cluster summaries only. SQL filtering searches challenge labels and
community-visible reports, never private report content. Search results expose
no user IDs, transcripts, or exact coordinates. The additive
`20261128040000_global_problem_discovery.sql` migration grants the listing RPC
to anonymous and authenticated callers; backend response validation enforces
the public-only contract as well.

## Local prototype

Follow the root README to configure local Supabase and start FastAPI and
Next.js. The AI key is optional for the manual submission path. Do not connect
prototype testing to production.

## Scope and limitations

This is a prototype, not the complete ecosystem in the master concept. The
implemented reporting taxonomy remains the existing fixed public, personal,
and business categories. It does not yet include administrator-managed
categories, a geographic map, verified organizations, government/NGO portals,
team workspaces, challenge funding, a solver earnings system, moderation
workflows, or a consent-based knowledge library. Wispr Flow integration and
automated organization/solver verification are not implemented. Browser
dictation depends on supported browser APIs and user microphone permission.

AI-generated summaries are suggestions, not verified facts. Manual reports
contain only user-entered values. Simulated functionality is not presented as
real payment, research, verification, or solution delivery.

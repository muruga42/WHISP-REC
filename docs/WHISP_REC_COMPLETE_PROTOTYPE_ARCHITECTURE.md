# WHISP REC Complete Prototype Architecture

## System

WHISP REC remains a Next.js, FastAPI, Supabase, and Sarvam prototype.

- Frontend: `frontend/app`, `frontend/components`, `frontend/lib`
- Backend: `backend/app`
- Database: `frontend/supabase/migrations`
- Voice: `frontend/components/central-voice-engine.tsx`
- Speech: `backend/app/speech.py`
- Translation: `backend/app/translation.py`
- Classification: `backend/app/structuring.py`
- Discovery: `backend/app/solution_discovery.py`
- Solutions: `backend/app/solutions.py`

## User workflow

```mermaid
flowchart TD
  A[Reporter selects SELF, PUBLIC, or BUSINESS] --> B[Voice or text input]
  B --> C[Optional private audio upload]
  C --> D[Sarvam Saaras v4 or local fallback]
  D --> E[Original and normalized transcript]
  E --> F[Sarvam translation]
  F --> G[Sarvam 105B structuring]
  G --> H[Scope, category, subcategory, skills, status]
  H --> I[User correction and confirmation]
  I --> J[Supabase report RPC]
  J --> K[Discovery and provider matching]
  K --> L[Community or authorized provider proposal]
  L --> M[Review, verification, approval, implementation]
```

## V2 additions

- Shared V2 taxonomy: `frontend/lib/v2-taxonomy.ts`
- Backend taxonomy mirror: `backend/app/taxonomy.py`
- Five problem statuses:
  - `EXISTING_SOLUTION_IDENTIFIED`
  - `ACTIONABLE`
  - `RESEARCH_NEEDED`
  - `INSUFFICIENT_INFORMATION`
  - `NO_KNOWN_SOLUTION_IDENTIFIED`
- Provider authorization and solution status history tables.
- Public-only `/reports` discovery constraint.
- Provider-match RPC and report-detail relevance section.
- Public report solution proposals require a verified NGO or government organization.

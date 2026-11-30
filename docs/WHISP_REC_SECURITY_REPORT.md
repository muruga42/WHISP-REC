# WHISP REC Security Report

## Retained controls

- Supabase Auth bearer tokens.
- Active account and terms checks.
- Owner-derived report and solution identities.
- RLS on identity, organization, recording, transcript, provider, and history tables.
- Private report and private audio access checks.
- Public-only report and cluster RPC access.
- File size and MIME validation.
- Engine 03 rate limits.

## V2 controls

- Provider authorization cannot be self-approved.
- Organization provider requests require an owner/admin membership.
- Public-provider authorization review is administrator-only.
- Public report proposals require a verified NGO or government organization.
- PUBLIC proposals require an approved provider authorization matching scope/category.
- Provider matches require report accessibility and approved authorization status.
- Solution status transitions remain ownership/admin constrained.

## Remaining security work

- Add formal isolated database integration coverage for all V2 report statuses and fields.
- Public ordinary-user solution submission was rejected in prior local QA (PASS); retain a direct regression test.
- Add direct negative tests for provider role escalation.
- Confirm organization verification and provider authorization cannot be combined incorrectly.
- Physical microphone and human-speech validation remain.
- **V2 migration/RLS validation:** PASS against loopback Supabase.
- **Cross-user private report access:** PASS — another synthetic user received 404.
- **Public ordinary-user solution block:** PASS — ordinary user received 403.
- **Provider authorization visibility:** PASS — NGO user saw 1 own authorization; ordinary user saw 0.
- **Organization visibility:** PASS — NGO user saw 1 own organization; ordinary user saw 0.
- **Solution history visibility:** PASS — report owner and solution owner saw 6 history rows; ordinary user saw 0.
- **Sarvam credentials:** PASS — key presence was verified without displaying values; key is server-only.
- **Sarvam SSL verification:** PASS — backend used normal certificate verification; DNS and TLS 1.3 succeeded. — report owner and solution owner saw 6 history rows; ordinary user saw 0.
- **Public official solution:** PASS — only the synthetic verified NGO organization could submit; ordinary submission was rejected.
- **Unverified organization public solution:** PASS — synthetic unverified organization submission returned 403.
- **Browser owner completion:** PASS — reporter browser showed and invoked `Verify and complete`.
- **Browser NGO lifecycle:** PASS — verified NGO used Start work and Submit implementation.
- **Report publication authorization:** PASS — publish RPC requires an authenticated registered owner and keeps SELF reports private.
- **Report publication visibility:** PASS — PUBLIC/BUSINESS community reports publish; PRIVATE SELF visibility is preserved.

## Community Reports security revalidation — 2026-11-29

### Verified controls

- The Community page calls the dedicated `/v1/community-reports` listing, not the legacy broad report-list response.
- Local anonymous requests returned only PUBLISHED, consented, community-visible PUBLIC records. SELF/personal and BUSINESS scope filters returned zero rows.
- Search, status, sorting, and pagination did not expand the eligibility boundary. Two API pages had no overlapping IDs.
- The listing response contained only the approved report-card fields: report ID, public scope, title, translated description, category, location, language codes, publication/report status, and dates. It did not include user IDs, transcripts, evidence files, or internal analysis fields.
- An owner could publish their own synthetic PUBLIC draft. Another registered user received 403 when attempting to publish it and 404 when requesting the owner’s draft detail.
- Publishing a synthetic private SELF/personal report left it private and absent from discovery. Anonymous detail read remained available only for the published PUBLIC report.
- The local 503/error-state test was intentionally injected and recovered through Retry; a subsequent clean browser reload had no console errors or failed API requests.

### Residual data-minimization finding

The separate legacy `GET /v1/reports` endpoint still returns additional fields, including original/source/translated transcripts, evidence fields, required-solution data, and internal analysis metadata, for rows restricted by its database function to PUBLISHED, consented PUBLIC reports. The endpoint did not return a submitter/user ID in the observed response, and no private, unpublished, SELF, or BUSINESS row was observed. This is not evidence that private records bypass RLS, but it is broader disclosure than the `/reports` UI needs and should receive a product/data-sharing decision. It was left unchanged to preserve the legacy API and report-detail behavior; Community discovery no longer consumes it.

**Assessment:** Community listing privacy boundary — PASS. Broader public-report data minimization — REVIEW REQUIRED before treating all report-discovery APIs as least-privilege.

### Not tested in this phase

- Business organization/provider publishing authorization was not exercised with a synthetic organization in this audit.
- Rejected-publication handling is not applicable to the current DRAFT / READY_TO_PUBLISH / PUBLISHED schema.
- Real-human microphone and speech checks remain not tested.

## Full-system security acceptance addendum — 2026-11-29

All security checks in this addendum used the isolated loopback QA stack. No production service or data was accessed.

### Confirmed public-listing overexposure and fix

The legacy `GET /v1/reports` handler returned the complete row from `rec_list_public_reports`. The function was `SECURITY DEFINER`, executable by `anon`, and selected original/source/translated transcripts, evidence references, required-solution data, missing-information metadata, and other fields. Its SQL eligibility predicate did correctly require `PUBLISHED`, `public` scope, `community` visibility, and consent; no private or unpublished row was observed. The issue was excessive data returned for already-public rows, not evidence of an RLS bypass.

Repository caller review found:

- The `/reports` UI consumes only report ID, title, summary, category, location, original/report language codes, status, and creation date.
- Solution discovery calls the RPC directly and consumes report ID, title, summary, and category.
- No other in-repository caller was found. External consumers cannot be enumerated from this repository.

The HTTP route now validates and returns the nine UI fields only. Additive migration `20261129160000_public_report_listing_minimal_projection.sql` applies the same minimal projection inside the anonymous RPC, preventing clients from bypassing the backend projection. The RPC signature, filters, ordering, page limits, and PUBLIC/published/consented eligibility predicates are unchanged. The local migration was applied only to the isolated QA database.

### Verification

- Legacy GET response compatibility test: PASS; the nine fields required by the existing UI remain present and transcript/internal fields are absent.
- Anonymous direct RPC check against local QA: PASS; returned exactly the same nine allowed keys.
- Full backend suite after the change: PASS — 110 passed, 10 skipped, 39 subtests passed.
- Cross-user private report and unauthorized publish checks: PASS in prior synthetic local QA; not re-executed in this run.
- Public ordinary-user solution block and unverified-organization block: PASS in prior local QA; not re-executed in this run.
- Provider/organization ownership visibility and solution history boundaries: PASS in prior local QA; not re-executed in this run.
- Government-organization authorization and solution rejection path: NOT TESTED.
- Real-human microphone/storage behavior: NOT TESTED.

The direct RPC result shape is narrower than before. In-repository consumers were reviewed and compatibility-tested; unknown external consumers of the RPC may need adjustment. No database tables, policies, credentials, or production infrastructure were changed.

**Prior security assessment:** Public discovery authorization boundary — PASS. Transcript/internal-field exposure through the legacy HTTP and anonymous RPC listing — FIXED and verified locally. This assessment is superseded by the final human-assisted UAT below.

## Final human-assisted security UAT — 2026-11-29

The local frontend/backend health checks passed; no production URL or hosted Supabase was accessed.

| Security case | Result | Evidence |
|---|---|---|
| Ordinary user cannot self-assign Administrator | PASS (prior local API test) | Self-assignment was rejected with HTTP 400. |
| Unauthorized user cannot publish another user's report | PASS (prior local synthetic test) | Publish returned HTTP 403. |
| Unverified organization cannot submit an official solution | PASS (prior local API test) | Submission returned HTTP 403. |
| Cross-user private report detail | PASS (prior local synthetic test) | Other user received HTTP 404. |
| Unauthorized solution approval | NOT TESTED in this run | No fresh authorized/unauthorized reviewer accounts were created. |
| Unauthorized evidence-file access | NOT TESTED in this run | No evidence files were uploaded or fetched. |
| Public report listing / anonymous RPC projection | PASS | Existing allowlist tests and direct local RPC test passed; no transcript or internal-analysis keys were returned. |
| Microphone permission and private recording ownership | BLOCKED | A shared Speak view contained an unverified 14-second recording. The human tester asked that it remain untouched. No permission action, playback, upload, or deletion was attempted. |
| Secret exposure / production access | PASS | No credential values were printed; all endpoint checks used loopback QA. |
| Relevant security regression tests | PASS | 69 passed, 6 subtests passed. Full backend suite: 110 passed, 10 skipped, 39 subtests passed. |

No confirmed new security defect was found, and no account, report, recording, or evidence object was created in this attempt. Earlier exact-ID synthetic cleanup remains verified.

The visible “Browser speech recognition could not start” message was attached to an unknown existing recording and is not treated as a reproducible security or application failure. Its source and content were not inspected, played, uploaded, or deleted.

**Final security/UAT verdict: NOT READY** — microphone upload/STT and solution-approval/evidence-access authorization still need controlled validation in a fresh isolated session.

## Isolated browser audio-storage revalidation

The latest local-only browser test exercised the existing recording engine with Chrome's virtual microphone and synthetic speech. For both Problem and Knowledge modes:

- The authenticated upload returned HTTP 201 and registered owner-linked metadata.
- The private Storage object was retrievable by its owner, and its bytes matched the uploaded preview Blob.
- A second synthetic user could not retrieve the object through either the application API or authenticated Storage.
- Exact test recordings and Auth accounts were cleaned; follow-up QA queries found no matching synthetic accounts or recordings.

**Physical microphone:** NOT TESTED. Virtual-device results do not establish human microphone permission or human-voice capture. The overall security/UAT verdict remains NOT READY pending the other untested authorization cases listed above. The only database changes were the reviewed, non-destructive migration/function corrections in the isolated QA database; production was not accessed.

## Voice-correction security follow-up — 2026-11-29

- **PASS:** `report_correction` is now an authenticated Engine 03 rate-limit action, capped at 20 requests/hour. The additive migration was applied only to the loopback QA database.
- **PASS:** Backend correction responses are reduced to changed, allowed fields; unchanged fields in a provider-returned full report are ignored, and changed unsupported fields are rejected.
- **PASS:** The Knowledge title correction is mapped to the Knowledge Report title field, not the unrelated outer report title.
- **PASS (prior runs):** Isolated browser testing verified owner-authenticated private correction upload, transcription, title update, and draft persistence in Problem and Knowledge review flows.
- **BLOCKED (latest Problem retests):** Two post-hardening correction-only runs reached live Saaras transcription but received HTTP 503. Each run cleaned its tracked synthetic recording and account.
- **PASS:** Exact synthetic QA recordings and accounts were cleaned; final QA queries returned zero matching accounts or associated recording rows.
- **BLOCKED (transient provider):** A combined Knowledge rerun received HTTP 503 from Saaras during correction transcription. A separate Knowledge correction-only run passed.
- **NOT TESTED:** Physical microphone, human speech, consented report submission/publication, government authorization, unauthorized solution approval, and unauthorized evidence access remain unverified.

The local rate-limit migration and browser tests do not alter production. No private bucket was made public, and no existing user data was deleted.

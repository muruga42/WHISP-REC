# WHISP REC Complete Test Report

## Executed

| Check | Result |
|---|---|
| Frontend typecheck | PASS |
| Frontend production build | PASS |
| Frontend Node tests | 8 PASS, 4 SKIPPED |
| Focused backend V2 tests | 32 PASS |
| Full backend suite | 103 PASS, 10 SKIPPED |
| Backend Python compile | PASS |
| Docker Engine | PASS — Docker Desktop engine responded and loopback containers were running |
| Local Supabase migration 20261129120000 | PASS — V2 tables, columns, functions, policies, and constraints verified |
| Local Supabase migration 20261129130000 | PASS — lifecycle and report-detail compatibility functions applied |
| Local Supabase RLS | PASS — NGO/ordinary organization, provider authorization, and solution-history visibility checked |
| Browser login | PASS — synthetic NGO, reporter, and admin accounts logged in |
| Browser SELF report | PASS — manual text entry, confirm, save, and report detail |
| Browser PUBLIC report | PASS — manual text entry, location, confirm, save, and report detail |
| Browser BUSINESS report | PASS — manual text entry, confirm, save, and report detail |
| Browser organization page | PASS — verified NGO organization details displayed |
| Browser admin provider queue | PASS — approved provider authorization displayed |
| Browser NGO public solution | PASS — organization selected and official solution submitted |
| Browser solution lifecycle | PASS — under_review, accepted, in_progress, implementation_submitted, and completed |
| Browser report discovery search | PASS — report title/query and location filters returned the synthetic PUBLIC report |
| Browser cluster discovery search | PASS — text search returned the Loopback QA Ward cluster |
| Browser microphone start/stop/preview/cancel | PASS — PCM recording produced preview and cancel/retry controls |
| Browser secure audio upload | PASS — automation PCM audio was saved privately |
| Live Sarvam classification | PASS — SELF, PUBLIC, and BUSINESS all returned normalized validated reports |
| Live Sarvam translation | PASS — `/translate` returned HTTP 200 and Tamil text |
| Real microphone | NOT TESTED — browser automation detected one audio input but getUserMedia returned an Error; no real human grant was available |
| Real human live speech transcription | NOT TESTED — no real human speaker/microphone grant was available |
| Live Sarvam speech fixture transcription | PASS — real `POST /speech-to-text` call returned Saaras v4 transcript |
| Live Sarvam browser upload and backend transcription | PASS — private audio upload 201, transcription 201 |
| Live Sarvam text translation | PASS — English-to-Tamil returned translated text with HTTP 200 |
| Sarvam TLS/DNS | PASS — DNS resolved, TCP 443 reached, backend TLS 1.3 handshake succeeded |
| Browser transcript editing | PASS — title and summary became editable after Edit and saved values appeared on report |
| Report detail simplification | PASS — browser detail showed category, status, title, description, original transcript disclosure, and only Publish/Published action |
| PUBLIC draft publishing | PASS — draft was absent from public discovery, publish API returned PUBLISHED, and public discovery showed it after publish |
| SELF publish privacy | PASS — publish API kept SELF report visibility private |
| BUSINESS publish API | PASS — publish API returned PUBLISHED for synthetic business report |
| Publish route backend test | PASS — mocked RPC shape test added and backend suite passed |
| Synthetic QA cleanup | PASS — exact resume QA reports, clusters, accounts, organizations, provider authorizations, solutions, history, and voice storage removed |

The full backend run used a process-only synthetic key. Provider HTTP calls in the suite were mocked.

## Remaining not executed

- Real human speech transcription.
- Real human microphone playback.
- No remaining live translation blocker.

## Known baseline failure

Without a process key, one translation test can return 503 before its mocked provider call. With a process-only synthetic key, the full backend suite passed.

## V2 workflow classification

| Workflow | Classification | Evidence |
|---|---|---|
| SELF reporting | PASS | Browser manual text report submitted and private report detail loaded |
| PUBLIC reporting | PASS | Browser public report submitted with location and report detail loaded |
| BUSINESS reporting | PASS | Browser business report submitted and report detail loaded |
| Organization verification | PASS API/browser | Synthetic NGO verification was approved through API and verified in browser |
| Provider authorization | PASS API/browser | Synthetic provider request approved and visible in admin browser queue |
| Provider matching | PASS | Live provider-match RPC returned the approved synthetic NGO |
| Solution lifecycle | PASS | under_review, accepted, in_progress, implementation_submitted, attachment, and completed states passed |
| Implementation evidence | PASS API | Text attachment upload returned 201 |
| Real microphone | NOT TESTED | Browser automation had no usable real-human microphone grant |
| Live Sarvam classification | PASS | Three scope/classification calls returned normalized valid reports |
| Live Sarvam translation | PASS | English-to-Tamil HTTP 200 with real provider output |
| Live Sarvam speech fixture transcription | PASS | Saaras v4 returned the exact text spoken by the local TTS fixture |
| Real human live speech transcription | NOT TESTED | No real human speaker/microphone grant |
| Report publishing | PASS | PUBLIC draft moved to PUBLISHED; SELF remained private; PUBLIC discovery updated |

## Community Reports revalidation — 2026-11-29

All tests below used the loopback frontend, backend, and isolated local Supabase stack. No hosted/production service was accessed.

| Check | Result |
|---|---|
| Community page loads 8 eligible reports | PASS — cards showed full report descriptions, title, category, PUBLIC scope, location when present, status, date, languages, report ID, and the existing detail link |
| Search by title, full description, and location | PASS — title, a phrase occurring only in the full description, and Kondaraikurichi each returned the expected report |
| Category and status filters | PASS — Water and Resolved returned matching records |
| Scope filters | PASS — public results were discoverable; SELF/personal and BUSINESS filters returned zero |
| Newest/oldest sorting | PASS — UI ordering and API timestamp monotonicity verified |
| Pagination API | PASS — offsets 0 and 4 returned four records each without overlap |
| Community UI Load More | PASS — 13 temporary published fixtures raised the total to 21; page loaded 20 then 21 unique report IDs |
| Loading, empty, error, retry states | PASS — loading status observed; unmatched search showed empty state; injected local 503 displayed a useful error; Retry recovered |
| Detail link | PASS — selected card opened `/reports/{same report_id}` |
| Responsive layouts | PASS — widths 390, 768, and 1440 had no horizontal overflow; page heading remained visible |
| Browser console/network | PASS after services stabilized — clean reload had no console errors or failed API requests. The injected 503 and its console message were intentional; the interrupted RSC navigation request was an expected navigation abort |
| Anonymous Community API field projection | PASS — only the approved public-card allowlist was returned; rows were PUBLISHED, consented PUBLIC records |
| Synthetic signup/login/profile completion | PASS — two temporary accounts signed up, logged in, and completed profile registration |
| PUBLIC draft → publish → Community | PASS — draft was absent before publishing; owner publish returned PUBLISHED; the report then appeared through description-only search and public detail read |
| Unauthorized publish and draft detail | PASS — another account received 403 publishing the report and 404 for the owner’s unpublished draft |
| SELF privacy | PASS — a private personal/SELF report remained private after its owner published it and did not appear in Community search |
| BUSINESS publication authorization | NOT TESTED in this revalidation — Business filter exclusion was tested; no business organization/report was created |
| Rejected reports | NOT APPLICABLE — the current publication schema has DRAFT, READY_TO_PUBLISH, and PUBLISHED; no rejected state exists |
| Frontend typecheck | PASS — `npm run typecheck` |
| Frontend tests | PASS with skips — 8 passed, 4 skipped, 0 failed |
| Frontend production build | PASS — `npm run build` |
| Backend Python compile | PASS — `python -m compileall -q app tests` |
| Full backend suite | PASS with skips — 107 passed, 10 skipped, 39 subtests passed |

The four frontend skips require integration-specific Supabase/JWT/app environment variables or a local prototype URL. The direct local signup/login/profile and publish lifecycle checks above covered the account and publishing paths relevant to this audit.

### QA assertions corrected

- One initial test assertion incorrectly expected `scope=personal` to be invalid. It is a valid filter and correctly returns zero rows; the corrected scope checks passed.
- One API sort comparator initially required newest and oldest arrays to be exact reversals. Tied timestamps make that stronger than the contract; timestamp monotonicity was then verified in both directions and passed.
- The first error-state probe queried a nested alert that does not exist; checking the actual alert container confirmed the expected error and Retry behavior.

### Synthetic data cleanup

PASS — exact records created for this revalidation were removed from local QA: 3 synthetic accounts, 15 synthetic reports, and their 15 clusters. The pagination manifest was removed after cleanup. Existing reports were not deleted; the Community count returned to 8. No cleanup was run against production.

### Limitations and readiness

- Browser-level microphone/Sarvam, solution, and organization/provider workflows were not re-executed in this Community audit; their prior evidence remains recorded above. The real human microphone and human-speech checks remain NOT TESTED as stated in the baseline report.
- `GET /v1/reports` remains a separate legacy public listing used by `/reports`. It returns extra fields (including transcript and internal analysis fields) for rows already constrained to published, consented PUBLIC reports. The Community page now uses the sanitized endpoint and does not receive those fields. This audit did not change the legacy API contract; review whether those fields are intentionally public before broader release.
- Git diff comparison is unavailable: the Git worktree root is `C:\Users\MURUGA`, and `whisp/` is reported as untracked, so there is no tracked baseline to diff against.

**Community audit verdict at that time: READY WITH KNOWN LIMITATIONS** — Community discovery and its publication/privacy boundary passed local validation. The legacy public listing's extra-field disclosure then required a data-sharing decision; it was fixed and revalidated in the later full-system acceptance below. Manual user acceptance and real-human audio testing remain outstanding.

## Full-system acceptance addendum — 2026-11-29

All current execution used the isolated loopback frontend, backend, and Supabase QA stack. No hosted/production service was accessed.

| Acceptance check | Result | Evidence / limitation |
|---|---|---|
| Signup validation and account creation | PASS (local API; prior execution) | Invalid email and weak password rejected; signup and duplicate-email handling returned the expected results. Synthetic account was cleaned up. |
| Profile setup and registration completion | PASS (local API; prior execution) | Profile update and registration completion succeeded; self-assignment of Administrator was rejected. |
| Login, logout, and login again | PASS (local API; prior execution) | Login and identity lookup succeeded; logout returned 204, the old token was rejected, and a subsequent login succeeded. |
| Browser reload session persistence | NOT TESTED | No isolated authenticated browser session was created for this acceptance run. |
| SELF / PUBLIC / BUSINESS scope selection | PASS (browser UI) | Manual workflow exposed the correct category sets for each scope. |
| Speak → Review → Confirm single-page transitions | PASS (browser UI, manual draft) | Edited title and description flowed through Review and Confirm, Back returned to Review, and the URL stayed `/speak`. Consent disabled Confirm until checked. |
| Report creation during this browser check | PASS (no write) | No POST to `/api/reports` occurred; no report ID was created; the exact QA session draft keys were cleared. |
| Real microphone recording and human speech | NOT TESTED | No human microphone grant or speaker was used. |
| Live speech transcription | NOT TESTED in this run | A prior local Sarvam fixture transcription passed; that is not evidence of human microphone acceptance. |
| Translation and classification | PASS (prior local provider and mocked tests) | Earlier QA recorded a live translation and classification pass; backend regression tests also passed. Not re-executed in this run. |
| Report confirmation, publishing, Community visibility, and detail | PASS (prior local synthetic lifecycle) | Prior isolated PUBLIC publish-to-Community and SELF privacy checks passed; all exact test records were cleaned. Not re-executed in this run. |
| Specialist discovery and provider authorization | PASS (prior local QA) | Prior verified-organization and provider-authorization evidence remains valid; not re-executed in this run. |
| Organization registration and verification | PASS for synthetic NGO (prior local QA) | Administrator approval was exercised. Government-organization verification was NOT TESTED. |
| Solution proposal and implementation lifecycle | PASS for prior synthetic lifecycle | Prior QA exercised review, acceptance, work, implementation submission, text evidence attachment, and completion. Rejection flow and binary evidence upload were NOT TESTED in this run. |
| Reporter / ordinary user / specialist / verified NGO / administrator authorization | PASS (prior local API/browser evidence) | Cross-owner and role boundaries were exercised in prior local QA; not re-executed in this run. |
| Government organization authorization | NOT TESTED | No synthetic government organization was created for this run. |
| Legacy `GET /v1/reports` compatibility and data minimization | PASS | In-repository callers were checked. The Reports UI's nine required fields are preserved; an allowlist is now applied by the HTTP API and public RPC. Anonymous local RPC verification returned only those nine fields. |
| Frontend typecheck | PASS | `npm run typecheck` |
| Frontend tests | PASS with skips | `npm test`: 8 passed, 4 skipped, 0 failed. Skips require test-only Supabase/JWT/app credentials or a local prototype URL. |
| Frontend production build | PASS | `npm run build` |
| Backend Python compile | PASS | `python -m compileall -q app tests` in the local QA container. |
| Backend full suite | PASS with skips | `python -m pytest -q -ra`: 110 passed, 10 skipped, 39 subtests passed. Skips are live Sarvam calls and model acceptance requiring explicit flags/fixtures. |
| Synthetic QA cleanup | PASS | No account or report was created by the current browser-stage test. Earlier synthetic accounts/reports were cleaned by exact IDs; existing QA records were preserved. |

### Confirmed issue fixed

The legacy public-report RPC returned transcript, evidence, and internal-analysis fields even though no in-repository GET caller needed them. All repository call sites were reviewed: `/reports` consumes the nine fields listed in its `PublicReport` type, while solution discovery uses only report ID, title, summary, and category. The HTTP response now projects those nine fields, and additive migration `20261129160000_public_report_listing_minimal_projection.sql` applies the same allowlist at the anonymous RPC boundary. Existing filters, pagination, and published/consented PUBLIC eligibility conditions remain unchanged. API and local anonymous-RPC compatibility tests passed.

### Remaining limitations and verdict

Real-human microphone/STT acceptance, browser reload persistence, government-organization authorization, and solution rejection/binary-evidence paths remain outstanding. Browser stage validation intentionally stopped before confirmation could create a database record. The previously documented Community audit and manual acceptance limitations also remain.

**Prior automated/full-system disposition: READY WITH KNOWN LIMITATIONS** — automated checks passed and the confirmed public-listing overexposure was fixed. This disposition is superseded by the final human-assisted UAT below.

## Final human-assisted UAT attempt — 2026-11-29

Only loopback QA services were checked: frontend `127.0.0.1:3000` and backend `127.0.0.1:8000`. Health returned `ok`; the Community API returned 8 published PUBLIC reports. No production service was accessed.

| UAT case | Result | Evidence |
|---|---|---|
| Verify microphone permission | BLOCKED | No permission prompt was initiated. The shared local Speak view already showed a 14-second recording and “Browser speech recognition could not start”; its origin/content was unknown. |
| Real microphone recording, timer, stop, preview, playback | BLOCKED | The existing clip was not started, played, stopped, or discarded because its provenance was unknown and the human tester chose to leave it untouched. |
| Audio upload and backend response | NOT TESTED | No audio was uploaded. The shared page had an existing authenticated session, not the approved isolated synthetic account. |
| Sarvam speech-to-text, accuracy, language handling | NOT TESTED | No controlled recording was submitted to Sarvam. Earlier fixture-based results are not a pass for this human-assisted UAT. |
| Transcript edit and translation review | NOT TESTED in this run | The prior manual-draft test verified editable report text, not an actual human transcript/translation pair. |
| Scope selection and category mapping | PASS (prior local UI test) | SELF, BUSINESS, and PUBLIC displayed their expected category choices. |
| Consent required; no submit before consent | PASS (prior local UI test) | Confirm stayed disabled until consent was checked; no report POST occurred in that check. |
| PUBLIC publish and Community visibility | PASS (prior isolated synthetic test; not repeated) | Previously verified with exact synthetic records and cleanup. |
| SELF privacy after publication | PASS (prior isolated synthetic test; not repeated) | Previously verified absent from Community discovery. |
| Missing-information detection | PASS (automated tests only) | Backend regression suite passed; not exercised against a new live transcription. |
| Specialist discovery/provider registration | PASS (prior local QA; not repeated) | Prior synthetic provider authorization evidence remains recorded above. |
| NGO verification and solution lifecycle | PASS (prior local QA; not repeated) | Prior synthetic NGO approval and solution lifecycle evidence remains recorded above. |
| Government organization authorization | NOT TESTED | No synthetic government organization was used. |
| Solution rejection/revision | NOT TESTED | Not exercised in this attempt. |
| Text implementation evidence and completion | PASS (prior local QA; not repeated) | Prior synthetic lifecycle included text evidence and completion. Binary evidence upload was NOT TESTED. |
| Prevent self-assigned Administrator role | PASS (prior local API test) | Attempted self-assignment was rejected with HTTP 400. |
| Unauthorized report publishing | PASS (prior isolated synthetic test) | Another user received HTTP 403. |
| Unverified organization official solution | PASS (prior local API test) | Submission was rejected with HTTP 403. |
| Cross-user private report access | PASS (prior isolated synthetic test) | Another user received HTTP 404. |
| Unauthorized solution approval and private evidence access | NOT TESTED in this run | No new role/evidence records were created. |
| Frontend typecheck | PASS | `npm run typecheck` |
| Frontend tests | PASS with skips | 8 passed, 4 skipped, 0 failed. |
| Frontend production build | PASS | `npm run build` |
| Backend compile | PASS | `python -m compileall -q app tests` |
| Backend full suite | PASS with skips | 110 passed, 10 skipped, 39 subtests passed. The skips require live Sarvam credentials/flags or model fixtures. |
| Security regression modules | PASS | 69 passed, 6 subtests passed across API, solution, discovery, and public-RPC tests. |
| Synthetic data cleanup | PASS / NOT REQUIRED | No account, report, or upload was created in this attempt. The unknown existing recording was left untouched. Earlier synthetic fixtures were cleaned by exact IDs. |

### UAT disposition

The microphone path is the core acceptance blocker. A UI message about browser speech recognition was visible, but it cannot be attributed to a controlled test, so it is not counted as a defect or a failure. No confirmed new bug was found and no application code was changed.

**Final verdict: NOT READY** — the requested real microphone, upload, and Sarvam checks could not be safely performed against an isolated synthetic account. See the Remaining Work update for the human tester's next action.

## Isolated browser voice-pipeline revalidation

The latest run used only the loopback frontend/Supabase QA stack and a dedicated Compose database labeled `engine02-qa-final-verification`. Chrome's virtual audio device played local synthetic speech fixtures into the existing `getUserMedia`/MediaRecorder flow. This is browser-level virtual-microphone evidence, not a physical microphone or human-speech test.

| Case | Result | Evidence |
|---|---|---|
| Problem Reporting recording and preview | PASS (virtual input) | Existing MediaRecorder captured non-empty `audio/webm;codecs=opus`; preview bytes matched recorder chunks and playback started. |
| Knowledge Sharing recording and preview | PASS (virtual input) | Same checks passed independently at `/speak?mode=knowledge`. |
| Authenticated private upload and metadata | PASS | Both uploads returned HTTP 201; registered size, content type, and duration matched the uploaded Blob. |
| Supabase private object and retrieval | PASS | Stored bytes exactly matched the uploaded Blob; owner retrieval succeeded and a second synthetic user was denied. |
| Saaras v4 transcription | PASS (synthetic speech) | Both workflows returned HTTP 201 with preserved original/normalized transcript and detected English; phrase-match checks passed (14 and 15 unique words). |
| Translation | PASS (live provider) | Both Hindi-target translations returned HTTP 200 and differed from the normalized source transcript. |
| Sarvam 105B structuring | PASS (live provider) | Both requests returned HTTP 200 with the correct distinct `problem` and `knowledge` report types. |
| Editable review and original transcript preservation | PASS | Both drafts reached REVIEW, retained the original transcript, and accepted a title edit. No report was submitted or published. |
| Physical microphone and human speech | NOT TESTED | Only Chrome's virtual input was used. |
| Problem voice correction | PASS | The virtual correction instruction was transcribed, the requested title-only patch was applied, and the edited title persisted in review. |
| Knowledge voice correction | PASS in isolated correction run | The virtual instruction was privately uploaded and transcribed; the Knowledge title changed in the review form and persisted. A later combined Knowledge run hit a Sarvam transcription HTTP 503 during correction. |
| Confirmation/consent and publication in this browser run | NOT TESTED | The runner stops at editable review and creates no report. Earlier consent checks remain separate evidence. |
| Exact synthetic-data cleanup | PASS | The runner removed its two recordings and four Auth accounts; follow-up QA queries found zero matching synthetic accounts or recordings. |

During setup, the isolated QA database was missing the existing `20261128160000_sarvam_transcript_confidence` migration, and its rate-limit RPC was stale despite a later migration being recorded. The reviewed confidence migration and the existing `text_translate` RPC definition were applied only to the labeled local QA database. No production service or data was accessed.

Final post-change checks: frontend tests 10 passed / 4 skipped; typecheck and production build passed; backend suite 118 passed / 10 skipped / 39 subtests passed. No lint script or ESLint installation is configured in the frontend package.

**Voice-pipeline disposition: PASS with limitations** for the virtual-browser workflow. The previous overall `NOT READY` UAT verdict remains applicable to full acceptance because physical microphone/human speech and other previously listed authorization cases are still untested.

## Voice-correction regression follow-up — 2026-11-29

| Check | Result | Evidence |
|---|---|---|
| Rate-limit action | PASS | Additive migration `20261129210000_engine03_report_correction_rate_limit` allows the existing `report_correction` action at the existing `report_structure` limit of 20/hour. Applied and verified only in the isolated QA database. |
| Problem Report voice correction | PASS in earlier full run; latest retest BLOCKED | Earlier full virtual-browser flow passed through the title update. After the final backend hardening change, two correction-only retries recorded, previewed, and privately uploaded the correction audio, but live Saaras correction transcription returned HTTP 503 both times. |
| Knowledge Report voice correction | PASS (isolated correction run) | A synthetic review draft was restored; private correction audio was transcribed, and the Knowledge title changed in the review field and persisted. |
| Knowledge full flow with correction in one run | BLOCKED on provider availability | The main Knowledge recording, private storage, transcription, translation, structuring, and review passed. A combined rerun received HTTP 503 from Saaras during correction transcription. The separate correction-only test passed. |
| Provider patch isolation | PASS | Sarvam may return a full report or Knowledge-specific title key. The backend now returns only changed, allowed fields and rejects unsupported changes; regression tests cover both cases. |
| Physical microphone / human speech | NOT TESTED | Chromium virtual input is not evidence of physical microphone or human speech behavior. |
| Exact test cleanup | PASS | Each browser attempt, including both latest failed retries, reported exact cleanup. The browser runner removed its tracked synthetic account and recording; prior final QA queries found zero `rec-browser-*` accounts and zero associated recordings. |

The original local QA correction defects were the absent rate-limit action and the Knowledge title/payload mismatch; both were fixed and covered by passing regression tests. The latest Problem correction retests reached Saaras but received HTTP 503 twice, so post-hardening live correction remains blocked on provider availability. The error is surfaced rather than treated as a successful correction. No report was confirmed or published.

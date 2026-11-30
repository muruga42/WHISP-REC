# WHISP REC Remaining Work

## Required before full acceptance

1. Add formal database integration tests for the five problem statuses and all V2 fields.
2. Add a provider-authorization rejection test and verify the rejection path end to end. Public ordinary-user solution submission was already rejected in prior local QA.
3. Test physical microphone recording and human-voice transcription. Virtual Problem and Knowledge correction flows passed in earlier runs, but the latest post-hardening Problem correction retries both encountered live Sarvam Saaras HTTP 503 during transcription; retry when provider availability recovers.
4. Complete and validate implementation evidence submission UI and status-history display; prior QA covered text attachment submission.
5. Consolidate legacy `/solve/[clusterId]` and report-level solution submission without breaking compatibility.

## Current external-validation blockers

- Live Sarvam translation now passes for a real configured API request.
- Live Sarvam speech now passes for a valid Windows-synthesized English WAV fixture.
- Latest correction-only browser retries (two Problem attempts) reached Saaras with the privately uploaded virtual-microphone audio but received HTTP 503. Both attempts cleaned their exact synthetic account and recording. Treat the live correction step as BLOCKED, not PASS.
- An earlier browser speech attempt hit an SSL handshake timeout, but the timeout was not reproducible in the live backend STT test.
- Real human microphone and human-speech transcription remain NOT TESTED because browser automation did not provide a human speaker.

## Prototype limitations

- Organization verification is administrator-controlled prototype verification, not external legal verification.
- Provider authorization does not include formal evidence documents.
- Subcategory and skill IDs are fixed code-defined mappings.
- Sarvam live availability and response stability remain external dependencies.
- Research-needed status is stored/classified but has no dedicated researcher workflow.
- Notifications and formal moderation are not implemented.
- Legacy cluster solution submission remains for compatibility.

## Community Reports audit follow-up — 2026-11-29

- Legacy `GET /v1/reports` data minimization is implemented and verified locally: its UI response and anonymous RPC now return only the nine fields used by the existing Reports page. Unknown external RPC consumers remain a compatibility consideration.
- Complete manual user acceptance testing of `/community` and review the published-content consent/privacy language.
- Exercise Business publication with an authorized synthetic organization and a negative unauthorized-organization case.
- Run real-human microphone and speech-to-text acceptance checks; browser automation cannot substitute for a human microphone grant.
- The current Community validation passed: filter/search/sort, 21-record Load More, empty/error/retry, responsive widths, PUBLIC publish lifecycle, SELF privacy, and cleanup of all exact synthetic fixtures.
- Frontend typecheck/build and Node tests passed (8 passed, 4 skipped); backend compile and full pytest passed (107 passed, 10 skipped).
- Historical Community audit disposition: **READY WITH KNOWN LIMITATIONS**; its legacy-listing disclosure concern was fixed and verified in the later full-system acceptance below.

## Full-system acceptance update — 2026-11-29

### Completed and verified

- Frontend typecheck, Node tests, and production build passed. Node tests: 8 passed, 4 skipped, 0 failed.
- Backend compile passed. Full backend suite: 110 passed, 10 skipped, 39 subtests passed. Skips require explicit Sarvam-live or model-acceptance flags/fixtures.
- The browser manual-report path passed SPEAK → REVIEW → CONFIRM, including editing, Back navigation, scope/category sets, and required consent. It remained on `/speak`; no report POST or database record was created.
- Signup/profile/login/logout/re-login API lifecycle passed in prior local QA; exact synthetic account cleanup passed.
- Legacy public report list now has API and anonymous-RPC allowlist compatibility tests. The local RPC migration was applied and direct anonymous RPC returned only approved fields.
- Prior local Community, PUBLIC/SELF publication, provider authorization, NGO organization verification, and solution lifecycle evidence remains recorded above. It was not re-executed in this acceptance run.

### Still open / not tested

- Human microphone recording and human speech-to-text; prior Sarvam fixture tests do not replace this.
- Browser authentication session persistence after reload.
- Government-organization authorization and the provider-authorization rejection path.
- Formal database integration coverage for all V2 statuses/fields, binary evidence upload, and complete status-history UI.
- Manual user acceptance of the full workflow and Community page.
- No synthetic user or report was created by the current browser test. Earlier synthetic fixtures were cleaned by exact IDs; no existing data was deleted.

The local API migration and list projection were not deployed. No production service, schema, credentials, or data were accessed or changed.

**Prior automated/full-system verdict: READY WITH KNOWN LIMITATIONS.** This is superseded by the final human-assisted UAT below.

## Final human-assisted UAT — 2026-11-29

### Results

- **PASS:** Frontend typecheck, production build, and frontend tests (8 passed, 4 skipped, 0 failed).
- **PASS:** Backend compile and full pytest suite (110 passed, 10 skipped, 39 subtests passed).
- **PASS:** Targeted security regression modules (69 passed, 6 subtests passed).
- **PASS:** Loopback frontend/backend health and Community API smoke checks.
- **BLOCKED:** Real microphone permission, recording, timer, stop, preview, and playback. The shared Speak view already showed an unverified 14-second recording; the human tester instructed that it remain untouched.
- **NOT TESTED:** Audio upload, Sarvam STT, transcript accuracy/language handling, and a complete publish-to-Community journey in a fresh authenticated QA session.
- **PASS (prior local evidence):** Public/SELF report privacy, unauthorized publishing, self-admin rejection, NGO verification, and the synthetic NGO solution lifecycle.
- **NOT TESTED:** Government authorization, solution rejection/revision, unauthorized solution approval, and unauthorized evidence-file access.
- **PASS / NOT REQUIRED:** No account, report, or upload was created in this attempt; no cleanup was needed. The unknown recording was not played, uploaded, stopped, or deleted. Earlier synthetic fixtures were cleaned by exact IDs.
- No confirmed defect was established and no application code was changed during this UAT attempt.

### Next human action

1. Leave the existing 14-second recording untouched unless its owner chooses otherwise.
2. Open a fresh isolated browser session to `http://127.0.0.1:3000/speak`, signed in only with a synthetic local QA account.
3. Grant microphone permission to the local page and speak a non-sensitive synthetic test phrase.
4. Confirm recording timer, stop, preview, playback, local upload, backend result, Sarvam transcript/language accuracy, and the edit/confirm/publish path. Do not publish until explicitly consented.
5. Exercise government-organization, rejection/revision, solution-approval, and evidence-access authorization cases with synthetic records; clean only the exact records created and verify cleanup.

**Final verdict: NOT READY** — central real-microphone upload/STT acceptance and several requested authorization edge cases remain unverified. Resume only after the human provides a fresh isolated QA browser session.

## Voice-pipeline browser revalidation

- **PASS (virtual input):** Existing MediaRecorder capture, non-empty Blob, preview playback, authenticated private upload, metadata registration, exact-byte Storage retrieval, and cross-user denial.
- **PASS (live providers, synthetic speech):** Saaras v4 transcription, Hindi translation, and Sarvam 105B structuring for both Problem Reporting and Knowledge Sharing. Original transcript preservation and editable review passed.
- **PASS:** Exact cleanup of two recordings and four synthetic Auth accounts was verified.
- **NOT TESTED:** Physical microphone/human speech, voice correction, final confirmation/consent and publication in this browser run, plus the previously listed government-organization and solution-approval/evidence authorization cases.
- The local QA database required the already-existing transcript-confidence migration and an update to its stale translation rate-limit RPC. These changes were applied only to the isolated QA database.

Next action: have a human tester use a fresh local synthetic account and physical microphone to confirm permission, capture, preview, and transcription. Continue to withhold report publication unless the tester explicitly confirms consent. The automated virtual-input voice pipeline passes, but full UAT remains **NOT READY** while the physical and authorization checks above are outstanding.

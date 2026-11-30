# Central voice engine

The shared voice-to-report workflow is available at `/speak` for every
participant role. It uses the same recording and transcription UI regardless
of the user's declared capabilities.

## Flow

1. The browser requests microphone permission and records locally. Recording
   can be paused, resumed, stopped, cancelled, previewed, or discarded. The
   interface reports microphone permission errors and recording upload progress.
2. Where supported, the browser Web Speech API provides live recognition in
   English, Hindi, or Tamil. Hinglish uses Hindi recognition as a best-effort
   hint. Text entry remains available in every browser.
3. Browser audio is not uploaded automatically. The user can explicitly choose
   secure transcription; this uploads the recording through the authenticated
   Engine 02 endpoint to the user's private Supabase storage, then sends its
   recording ID and language hint to Engine 03. Uploads are capped at 25 MiB,
   decoded and checked against their declared media type before storage, and
   their duration is measured from the audio rather than trusted from the
   browser. Audio is held in memory during validation; no temporary audio file
   is written by FastAPI.
4. Engine 03 returns and stores the original transcript separately from its
   normalized copy. Faster-Whisper also returns transcript confidence. Saaras
   returns its documented language probability but no transcript confidence,
   so transcript and segment confidence are stored as null and the UI asks the
   user to review the transcript.
5. `/api/structure` proxies the authenticated request to FastAPI, which calls
   Sarvam-105B using the server-only key. The user reviews the original words
   and structured estimate, can edit it, and must still confirm visibility and
   consent before authenticated report submission.
6. The review page can read the title and summary aloud with browser speech
   synthesis. The text remains available when synthesis is unsupported.

## Provider boundary and configuration

The frontend never receives a speech-provider credential. Secure transcription
uses `POST /api/speech/transcribe`, a same-origin proxy to
`POST /v1/speech/transcribe`; Engine 03 retrieves audio only after validating
the caller's authenticated recording ownership. Reasoning uses the same
authenticated proxy boundary at `POST /v1/structure`.

The backend's `Transcriber` protocol is the provider boundary. Sarvam Saaras v4
is the default; set `ENGINE03_PROVIDER=faster-whisper` in the ignored
`backend/backend.env` file to select the optional local fallback. Configure
`SARVAM_API_KEY` in that same file. Docker Compose passes it only to FastAPI.
Never put a provider key in frontend code or `NEXT_PUBLIC_*` configuration.

Sarvam's official [Speech-to-Text REST documentation](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/rest-api)
documents `POST https://api.sarvam.ai/speech-to-text`, the
`api-subscription-key` header, `saaras:v4`, and `mode=transcribe` or
`mode=codemix`. It returns transcript text, detected language, optional
language probability, and optional timestamps. It does not provide ASR
segment/overall confidence; those scores are therefore nullable rather than
fabricated. The synchronous REST API is limited to 30 seconds; longer audio
must use Faster-Whisper or a future batch adapter.

AI structuring uses the official Sarvam chat completion API
`POST https://api.sarvam.ai/v1/chat/completions` with model `sarvam-105b`.
Provider responses are schema-validated before returning to the review form.
An unavailable provider leaves the manual report fallback available; the AI
draft is never saved as a confirmed submission without the user's review and
confirmation. Sarvam is the default structuring provider; set
`STRUCTURING_PROVIDER=anthropic` to select the preserved Anthropic route.

Secure speech transcription requires a registered user, a running FastAPI
backend configured with `ENGINE02_AUDIO_BASE_URL`, and a configured/available
Engine 03 provider. Both Sarvam features require a valid server-side
`SARVAM_API_KEY`; live provider behavior is not verified by mocked tests.

Browser speech recognition and speech synthesis vary by browser and installed
voices. The language options are hints, not a guarantee of provider support or
transcription accuracy. The additive Engine 03 migration makes unavailable
confidence values nullable; apply it only to an isolated local database before
testing Sarvam persistence.

The browser and FastAPI both enforce the upload size cap, including requests
without a declared content length. Storage transfers use a longer timeout than
ordinary Supabase requests to accommodate larger recordings. End-to-end
microphone, live Sarvam, and owner-isolation acceptance tests require explicit
manual microphone interaction, real language samples, and isolated loopback
Supabase credentials; mocked tests do not establish those acceptance results.

Authenticated Engine 03 recording uploads, transcriptions, and report
structuring use a PostgreSQL-backed fixed-window limit shared across backend
instances: 30 uploads, 10 transcriptions, and 20 structuring requests per user
per hour. The `20261128200000_engine03_shared_rate_limits.sql` migration must
be applied before these endpoints can use the limiter. It is present in the
isolated local QA migration history; that does not imply a production migration.

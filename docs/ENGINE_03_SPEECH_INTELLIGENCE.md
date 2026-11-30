# Engine 03 — Speech Intelligence

Engine 03 transcribes the original Engine 02 audio with Sarvam Saaras v4 by
default. It preserves the provider transcript separately from the normalized
copy and does not translate or structure a report. Requests require the
authenticated Engine 01 Supabase bearer token.

## Interface

All routes are versioned under `/v1`.

- `POST /v1/speech/transcribe` accepts an Engine 02 `audio_id` and optional
  `language_hint`. Missing or `unknown` hints request automatic detection;
  `mixed`/`hinglish` uses Sarvam's `codemix` mode.
- `GET /v1/speech/{transcript_id}` returns the stored transcript to its owner.
- `POST /v1/speech/{transcript_id}/reprocess` creates a new transcript version
  without replacing the original.

The backend fetches recording bytes only through Engine 02's authenticated
audio endpoint, forwarding the caller's token. Saaras REST transcription is
limited to 30 seconds. Audio decoding, declared-type validation, and size
limits are enforced before sending it to the provider.

## Provider and tests

`ENGINE03_PROVIDER` defaults to `sarvam`; `faster-whisper` remains an optional
local fallback. Configure `SARVAM_API_KEY` only in the backend environment.
Sarvam's REST endpoint is `POST https://api.sarvam.ai/speech-to-text`, using
`saaras:v4` and `transcribe` or `codemix` mode. Transcription and translation
are separate operations; translations use `sarvam-translate:v1`, preserving
the original transcript.

Run backend tests from `backend/` with:

```powershell
python -m unittest discover -s tests -v
```

Live provider tests are opt-in and make real billable API requests. Use only
consented, non-sensitive recordings. Set `WHISP_LIVE_SARVAM_TESTS=1`,
`ENGINE03_TEST_AUDIO_DIR`, and provide `sarvam_manifest.json` plus WAV fixtures
named `ta.wav`, `hi.wav`, `ml.wav`, `te.wav`, `bn.wav`, `en.wav`, `ta_en.wav`,
and `hi_en.wav`. Each manifest entry supplies `file`,
`expected_language_codes`, `expected_transcript`, and `target_language_code`.
Tests without a fixture are skipped; a skipped language is not verified.
Synthetic speech may be used for a language only when a suitable local voice is
installed, and must be reported as synthetic rather than a real-world sample.

The current workspace has no real multilingual audio fixtures. The live
transcription and end-to-end authenticated microphone workflow therefore
remain unverified until safe recordings and isolated QA credentials are
available. Mocked tests do not count as live provider verification.

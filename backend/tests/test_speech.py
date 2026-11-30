import io
import json
import os
import sys
import unittest
from urllib.error import HTTPError
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app
from app.languages import SARVAM_LANGUAGE_CODES
from app.speech import (
    FasterWhisperTranscriber,
    NoRecognizableSpeech,
    SarvamTranscriber,
    SpeechAudioTooLong,
    SpeechProviderInvalidResponse,
    SpeechProviderNotConfigured,
    SpeechProviderUnavailable,
    SpeechRecognition,
    SpeechSegment,
    get_transcriber,
    normalise_transcript,
)

_USER_ID = "6a1e5b64-79ed-4db4-b4ac-449a1a745103"
_AUDIO_ID = "01b4a1ef-7434-46db-8132-04aa81e0d1db"
_TOKEN = "test-user-jwt"


def _recognition(
    *,
    original: str = "hello, world",
    language: str = "en",
    confidence: float = 0.9,
    segments: tuple[SpeechSegment, ...] | None = None,
) -> SpeechRecognition:
    return SpeechRecognition(
        original_transcript=original,
        detected_language=language,
        language_confidence=0.95,
        segments=segments
        or (SpeechSegment(0, 1200, original, confidence),),
        overall_confidence=confidence,
        duration_ms=1200,
        model_name="faster-whisper/test",
        model_version="test-model+faster-whisper-test",
    )


class FakeGateway:
    def __init__(self) -> None:
        self.transcripts: list[dict] = []
        self.segments: dict[str, list[dict]] = {}
        self.rpc_calls: list[tuple[str, dict, str | None]] = []
        self.rate_limit_result = {"allowed": True, "retry_after_seconds": 0}
        self.rate_limit_calls: list[tuple[str, str]] = []
        self.identity = {
            "user": {
                "id": _USER_ID,
                "accountStatus": "active",
                "termsAcceptedAt": "2026-01-01T00:00:00+00:00",
            }
        }

    def get_identity(self, token: str) -> dict:
        return self.identity

    def select(self, table: str, token: str, query: dict) -> list[dict]:
        if table == "transcripts":
            rows = self.transcripts
        elif table == "transcript_segments":
            transcript_id = query["transcript_id"].removeprefix("eq.")
            return self.segments.get(transcript_id, [])
        else:
            return []
        for key in ("id", "user_id", "audio_id"):
            if key in query:
                value = query[key].removeprefix("eq.")
                rows = [row for row in rows if row.get(key) == value]
        return rows[: int(query["limit"])] if "limit" in query else rows

    def rpc(self, name: str, params: dict, token: str | None = None) -> dict:
        if name == "consume_my_engine03_rate_limit":
            self.rate_limit_calls.append((params["p_action"], token or ""))
            return [self.rate_limit_result]
        self.rpc_calls.append((name, params, token))
        transcript = {
            "id": params["p_transcript_id"],
            "user_id": self.identity["user"]["id"],
            "audio_id": params["p_audio_id"],
            "original_text": params["p_original_text"],
            "normalised_text": params["p_normalised_text"],
            "detected_language": params["p_detected_language"],
            "language_confidence": params["p_language_confidence"],
            "overall_confidence": params["p_overall_confidence"],
            "low_confidence": params["p_low_confidence"],
            "confidence_threshold": params["p_confidence_threshold"],
            "audio_duration_ms": params["p_audio_duration_ms"],
            "model_name": params["p_model_name"],
            "model_version": params["p_model_version"],
            "created_at": "2026-01-01T00:00:00+00:00",
            "reprocess_of": params["p_reprocess_of"],
        }
        self.transcripts.append(transcript)
        self.segments[transcript["id"]] = [
            {
                "segment_index": index,
                "start_ms": segment["start_ms"],
                "end_ms": segment["end_ms"],
                "text": segment["text"],
                "confidence": segment["confidence"],
            }
            for index, segment in enumerate(params["p_segments"])
        ]
        return {
            "id": transcript["id"],
            "audio_id": transcript["audio_id"],
            "created_at": transcript["created_at"],
        }


class SequenceTranscriber:
    def __init__(self, *results: SpeechRecognition | Exception) -> None:
        self.results = list(results)
        self.calls: list[tuple[bytes, str | None]] = []

    def transcribe(
        self,
        audio: bytes,
        language_hint: str | None,
        content_type: str = "audio/webm",
    ) -> SpeechRecognition:
        self.calls.append((audio, language_hint))
        self.content_type = content_type
        result = self.results.pop(0)
        if isinstance(result, Exception):
            raise result
        return result


class SpeechRouteTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.gateway = FakeGateway()
        self.gateway_patch = patch("app.api.create_gateway", return_value=self.gateway)
        self.gateway_patch.start()
        self.addCleanup(self.gateway_patch.stop)
        self.audio_patch = patch(
            "app.speech.fetch_engine02_audio",
            return_value=(b"audio-from-engine02", "audio/webm"),
        )
        self.fetch_audio = self.audio_patch.start()
        self.addCleanup(self.audio_patch.stop)
        self.transcriber = SequenceTranscriber(_recognition())
        self.transcriber_patch = patch(
            "app.speech.get_transcriber", return_value=self.transcriber
        )
        self.transcriber_patch.start()
        self.addCleanup(self.transcriber_patch.stop)
        self.auth_headers = {"Authorization": f"Bearer {_TOKEN}"}

    def test_transcribe_requires_authenticated_registered_user(self) -> None:
        response = self.client.post(
            "/v1/speech/transcribe",
            json={"audio_id": _AUDIO_ID},
        )

        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json(), {"error": "unauthenticated"})
        self.fetch_audio.assert_not_called()

    def test_transcribe_stores_both_text_versions_and_returns_segments(self) -> None:
        response = self.client.post(
            "/v1/speech/transcribe",
            headers=self.auth_headers,
            json={"audio_id": _AUDIO_ID, "language_hint": "en"},
        )

        self.assertEqual(response.status_code, 201)
        result = response.json()
        self.assertEqual(result["original_transcript"], "hello, world")
        self.assertEqual(result["normalised_transcript"], "Hello, world.")
        self.assertEqual(result["detected_language"], "en")
        self.assertEqual(result["model_version"], "test-model+faster-whisper-test")
        self.assertEqual(result["segments"][0]["start"], 0)
        self.assertEqual(result["segments"][0]["end"], 1.2)
        self.assertFalse(result["low_confidence"])
        stored = self.gateway.transcripts[0]
        self.assertEqual(stored["original_text"], "hello, world")
        self.assertEqual(stored["normalised_text"], "Hello, world.")
        self.assertEqual(stored["user_id"], _USER_ID)
        self.assertEqual(self.fetch_audio.call_args.args, (_AUDIO_ID, _TOKEN))
        self.assertEqual(self.transcriber.calls[0], (b"audio-from-engine02", "en"))

    def test_low_confidence_is_returned_and_stored(self) -> None:
        self.transcriber.results = [_recognition(confidence=0.2)]

        response = self.client.post(
            "/v1/speech/transcribe",
            headers=self.auth_headers,
            json={"audio_id": _AUDIO_ID},
        )

        self.assertEqual(response.status_code, 201)
        self.assertTrue(response.json()["low_confidence"])
        self.assertTrue(self.gateway.transcripts[0]["low_confidence"])
        self.assertEqual(self.gateway.transcripts[0]["confidence_threshold"], 0.65)

    def test_rate_limit_returns_retry_after_without_fetching_audio(self) -> None:
        self.gateway.rate_limit_result = {
            "allowed": False,
            "retry_after_seconds": 23,
        }
        response = self.client.post(
            "/v1/speech/transcribe",
            headers=self.auth_headers,
            json={"audio_id": _AUDIO_ID, "language_hint": "ta"},
        )
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.json(), {"error": "rate_limit_exceeded"})
        self.assertEqual(response.headers["retry-after"], "23")
        self.fetch_audio.assert_not_called()
        self.assertEqual(
            self.gateway.rate_limit_calls,
            [("speech_transcribe", _TOKEN)],
        )

    def test_provider_without_asr_confidence_round_trips_null_scores(self) -> None:
        self.transcriber.results = [
            SpeechRecognition(
                original_transcript="வணக்கம்",
                detected_language="ta-IN",
                language_confidence=None,
                segments=(SpeechSegment(0, 1200, "வணக்கம்", None),),
                overall_confidence=None,
                duration_ms=1200,
                model_name="sarvam/saaras:v4",
                model_version="saaras:v4",
            )
        ]

        response = self.client.post(
            "/v1/speech/transcribe",
            headers=self.auth_headers,
            json={"audio_id": _AUDIO_ID, "language_hint": "ta"},
        )

        self.assertEqual(response.status_code, 201)
        result = response.json()
        self.assertIsNone(result["language_confidence"])
        self.assertIsNone(result["overall_confidence"])
        self.assertIsNone(result["low_confidence"])
        self.assertIsNone(result["segments"][0]["confidence"])
        self.assertIsNone(self.gateway.transcripts[0]["overall_confidence"])

        retrieved = self.client.get(
            f"/v1/speech/{result['transcript_id']}",
            headers=self.auth_headers,
        )
        self.assertEqual(retrieved.status_code, 200)
        self.assertIsNone(retrieved.json()["overall_confidence"])
        self.assertIsNone(retrieved.json()["segments"][0]["confidence"])

    def test_reprocess_creates_version_without_replacing_original(self) -> None:
        self.transcriber.results = [
            _recognition(original="hello, world", language="en"),
            _recognition(original="வணக்கம்", language="ta"),
        ]
        initial = self.client.post(
            "/v1/speech/transcribe",
            headers=self.auth_headers,
            json={"audio_id": _AUDIO_ID},
        )
        original_id = initial.json()["transcript_id"]

        reprocessed = self.client.post(
            f"/v1/speech/{original_id}/reprocess",
            headers=self.auth_headers,
            json={"language_override": "ta"},
        )

        self.assertEqual(reprocessed.status_code, 201)
        self.assertNotEqual(reprocessed.json()["transcript_id"], original_id)
        self.assertEqual(self.gateway.transcripts[0]["original_text"], "hello, world")
        self.assertEqual(
            self.gateway.transcripts[1]["reprocess_of"], original_id
        )
        self.assertEqual(self.gateway.transcripts[1]["original_text"], "வணக்கம்")
        self.assertEqual(self.transcriber.calls[1][1], "ta")
        retrieved = self.client.get(
            f"/v1/speech/{original_id}", headers=self.auth_headers
        )
        self.assertEqual(retrieved.status_code, 200)
        self.assertEqual(retrieved.json()["original_transcript"], "hello, world")

    def test_segments_cover_full_audio_duration_including_silence_gaps(self) -> None:
        self.transcriber.results = [
            _recognition(
                segments=(
                    SpeechSegment(0, 100, "", 0.0),
                    SpeechSegment(100, 500, "hello", 0.9),
                    SpeechSegment(500, 800, "", 0.0),
                    SpeechSegment(800, 1100, "world", 0.8),
                    SpeechSegment(1100, 1200, "", 0.0),
                )
            )
        ]

        response = self.client.post(
            "/v1/speech/transcribe",
            headers=self.auth_headers,
            json={"audio_id": _AUDIO_ID},
        )

        self.assertEqual(response.status_code, 201)
        segments = response.json()["segments"]
        self.assertAlmostEqual(
            sum(segment["end"] - segment["start"] for segment in segments),
            1.2,
            places=3,
        )
        self.assertEqual(segments[0]["text"], "")
        self.assertEqual(segments[-1]["text"], "")

    def test_tampered_audio_returns_clean_error_without_persisting(self) -> None:
        self.audio_patch.stop()
        self.fetch_audio = patch(
            "app.speech.fetch_engine02_audio",
            return_value=(b"not an audio container", "audio/webm"),
        )
        self.fetch_audio.start()
        self.addCleanup(self.fetch_audio.stop)
        self.transcriber_patch.stop()
        self.transcriber_patch = patch(
            "app.speech.get_transcriber", return_value=FasterWhisperTranscriber()
        )
        self.transcriber_patch.start()
        self.addCleanup(self.transcriber_patch.stop)

        response = self.client.post(
            "/v1/speech/transcribe",
            headers=self.auth_headers,
            json={"audio_id": _AUDIO_ID},
        )

        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json(), {"error": "invalid_audio"})
        self.assertEqual(self.gateway.rpc_calls, [])

    def test_no_recognizable_speech_is_an_explicit_failure(self) -> None:
        self.transcriber.results = [NoRecognizableSpeech()]

        response = self.client.post(
            "/v1/speech/transcribe",
            headers=self.auth_headers,
            json={"audio_id": _AUDIO_ID},
        )

        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json(), {"error": "no_recognizable_speech"})
        self.assertEqual(self.gateway.rpc_calls, [])

    def test_sarvam_rest_duration_limit_is_reported(self) -> None:
        self.transcriber.results = [SpeechAudioTooLong()]

        response = self.client.post(
            "/v1/speech/transcribe",
            headers=self.auth_headers,
            json={"audio_id": _AUDIO_ID},
        )

        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.json(), {"error": "sarvam_audio_too_long"})
        self.assertEqual(self.gateway.rpc_calls, [])

    def test_other_users_cannot_retrieve_transcript(self) -> None:
        created = self.client.post(
            "/v1/speech/transcribe",
            headers=self.auth_headers,
            json={"audio_id": _AUDIO_ID},
        )
        transcript_id = created.json()["transcript_id"]
        self.gateway.identity["user"]["id"] = "ec188b2b-d683-4c7f-a2de-c217eae6127a"

        response = self.client.get(
            f"/v1/speech/{transcript_id}",
            headers={"Authorization": "Bearer other-user-token"},
        )

        self.assertEqual(response.status_code, 404)

    def test_invalid_audio_id_is_rejected_before_fetching_audio(self) -> None:
        response = self.client.post(
            "/v1/speech/transcribe",
            headers=self.auth_headers,
            json={"audio_id": "not-a-uuid"},
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "invalid_speech_request"})
        self.fetch_audio.assert_not_called()

    def test_normalization_preserves_code_mixing_and_formats_grouped_numbers(self) -> None:
        self.assertEqual(
            normalise_transcript("  hello,   வணக்கம் 1,234,567  "),
            "Hello, வணக்கம் 12,34,567.",
        )


_FIXTURE_DIRECTORY = os.getenv("ENGINE03_TEST_AUDIO_DIR", "")
_RUN_MODEL_ACCEPTANCE = os.getenv("ENGINE03_RUN_MODEL_ACCEPTANCE") == "1"


@unittest.skipUnless(
    _FIXTURE_DIRECTORY and _RUN_MODEL_ACCEPTANCE,
    "Set ENGINE03_TEST_AUDIO_DIR and ENGINE03_RUN_MODEL_ACCEPTANCE=1 to run real multilingual model acceptance tests.",
)
class MultilingualModelAcceptanceTests(unittest.TestCase):
    def test_four_language_samples_recognize_and_store_both_transcript_versions(self) -> None:
        fixture_dir = Path(_FIXTURE_DIRECTORY)
        expected = {
            "ta": ("ta.wav", {"ta"}),
            "hi": ("hi.wav", {"hi"}),
            "en": ("en.wav", {"en"}),
            "hinglish": ("hinglish.wav", {"hi", "en"}),
        }
        gateway = FakeGateway()
        client = TestClient(app)
        fixtures = {
            audio_id: ((fixture_dir / filename).read_bytes(), "audio/wav")
            for audio_id, (filename, _languages) in zip(
                (
                    _AUDIO_ID,
                    "2b4a1ef0-7434-46db-8132-04aa81e0d1db",
                    "3b4a1ef0-7434-46db-8132-04aa81e0d1db",
                    "4b4a1ef0-7434-46db-8132-04aa81e0d1db",
                ),
                expected.values(),
            )
        }
        with (
            patch("app.api.create_gateway", return_value=gateway),
            patch(
                "app.speech.fetch_engine02_audio",
                side_effect=lambda audio_id, _token: fixtures[audio_id],
            ),
            patch(
                "app.speech.get_transcriber",
                return_value=FasterWhisperTranscriber(),
            ),
        ):
            for (label, (filename, languages)), audio_id in zip(
                expected.items(), fixtures
            ):
                with self.subTest(language=label):
                    response = client.post(
                        "/v1/speech/transcribe",
                        headers={"Authorization": f"Bearer {_TOKEN}"},
                        json={"audio_id": audio_id},
                    )
                    self.assertEqual(response.status_code, 201)
                    result = response.json()
                    self.assertIn(result["detected_language"], languages)
                    self.assertTrue(result["original_transcript"].strip())
                    self.assertTrue(result["normalised_transcript"].strip())
                    saved = gateway.transcripts[-1]
                    self.assertEqual(
                        saved["original_text"], result["original_transcript"]
                    )
                    self.assertEqual(
                        saved["normalised_text"], result["normalised_transcript"]
                    )


class SpeechProviderSelectionTests(unittest.TestCase):
    def setUp(self) -> None:
        get_transcriber.cache_clear()
        self.addCleanup(get_transcriber.cache_clear)

    def test_sarvam_is_the_default_provider(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            self.assertIsInstance(get_transcriber(), SarvamTranscriber)

    def test_faster_whisper_remains_an_explicit_option(self) -> None:
        with patch.dict(
            os.environ, {"ENGINE03_PROVIDER": "faster-whisper"}, clear=True
        ):
            self.assertIsInstance(get_transcriber(), FasterWhisperTranscriber)


class SarvamAdapterTests(unittest.TestCase):
    def test_transcribe_maps_official_response_without_inventing_scores(self) -> None:
        response_body = {
            "request_id": "test-request",
            "transcript": "வணக்கம்",
            "language_code": "ta-IN",
            "segments": [{"text": "வணக்கம்", "start": 0.0, "end": 1.0}],
        }
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": "test-key"}),
            patch.dict(sys.modules, {"av": object()}),
            patch("app.speech._inspect_audio", return_value=1000),
            patch(
                "app.speech.urlopen",
                return_value=io.BytesIO(json.dumps(response_body).encode("utf-8")),
            ) as mocked_urlopen,
        ):
            result = SarvamTranscriber().transcribe(
                b"audio", "ta", "audio/wav"
            )

        request = mocked_urlopen.call_args.args[0]
        headers = {
            name.lower(): value for name, value in request.header_items()
        }
        request_body = request.data.decode("utf-8", errors="replace")
        self.assertEqual(headers["api-subscription-key"], "test-key")
        self.assertIn("saaras:v4", request_body)
        self.assertIn("ta-IN", request_body)
        self.assertIn("timestamp_granularity", request_body)
        self.assertEqual(result.original_transcript, "வணக்கம்")
        self.assertEqual(result.detected_language, "ta-IN")
        self.assertIsNone(result.language_confidence)
        self.assertIsNone(result.overall_confidence)
        self.assertIsNone(result.segments[0].confidence)
        self.assertEqual(result.model_name, "sarvam/saaras:v4")

    def test_hinglish_uses_codmix_mode_and_auto_detection(self) -> None:
        self.assertEqual(
            SarvamTranscriber._language_parameters("hinglish"),
            ("unknown", "codemix"),
        )
        self.assertEqual(
            SarvamTranscriber._language_parameters("en"),
            ("en-IN", "transcribe"),
        )
        self.assertEqual(
            SarvamTranscriber._language_parameters("hi"),
            ("hi-IN", "transcribe"),
        )

    def test_all_official_languages_and_code_mixed_mode_are_supported(self) -> None:
        self.assertEqual(len(SARVAM_LANGUAGE_CODES), 23)
        for language_code in SARVAM_LANGUAGE_CODES:
            with self.subTest(language=language_code):
                self.assertEqual(
                    SarvamTranscriber._language_parameters(language_code.lower()),
                    (language_code, "transcribe"),
                )
        self.assertEqual(
            SarvamTranscriber._language_parameters("mixed"),
            ("unknown", "codemix"),
        )

    def test_invalid_provider_response_is_rejected(self) -> None:
        with self.assertRaises(SpeechProviderInvalidResponse):
            SarvamTranscriber()._recognition_from_response(
                {"transcript": "some words", "language_code": "en-IN"},
                1000,
            )

    def test_missing_api_key_fails_before_network_or_audio_decode(self) -> None:
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": ""}),
            patch("app.speech._inspect_audio") as inspect_audio,
            patch("app.speech.urlopen") as mocked_urlopen,
        ):
            with self.assertRaises(SpeechProviderNotConfigured):
                SarvamTranscriber().transcribe(b"audio", None, "audio/wav")

        inspect_audio.assert_not_called()
        mocked_urlopen.assert_not_called()

    def test_http_and_timeout_failures_are_sanitized(self) -> None:
        api_key = "unit-test-key"
        failures = (
            (400, SpeechProviderUnavailable),
            (403, SpeechProviderNotConfigured),
            (429, SpeechProviderUnavailable),
            (500, SpeechProviderUnavailable),
        )
        for status_code, expected_error in failures:
            with self.subTest(status_code=status_code):
                provider_error = HTTPError(
                    SarvamTranscriber.endpoint,
                    status_code,
                    "provider error",
                    {},
                    io.BytesIO(b"provider response must not be logged"),
                )
                with (
                    patch.dict(os.environ, {"SARVAM_API_KEY": api_key}),
                    patch.dict(sys.modules, {"av": object()}),
                    patch("app.speech._inspect_audio", return_value=1000),
                    patch("app.speech.urlopen", side_effect=provider_error),
                    self.assertLogs("app.speech", level="WARNING") as captured,
                ):
                    with self.assertRaises(expected_error):
                        SarvamTranscriber().transcribe(
                            b"audio", "en", "audio/wav"
                        )
                self.assertNotIn(api_key, "\n".join(captured.output))
                self.assertNotIn(
                    "provider response must not be logged",
                    "\n".join(captured.output),
                )

        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": api_key}),
            patch.dict(sys.modules, {"av": object()}),
            patch("app.speech._inspect_audio", return_value=1000),
            patch("app.speech.urlopen", side_effect=TimeoutError()),
            self.assertLogs("app.speech", level="WARNING") as captured,
        ):
            with self.assertRaises(SpeechProviderUnavailable):
                SarvamTranscriber().transcribe(b"audio", "ta", "audio/wav")
        self.assertNotIn(api_key, "\n".join(captured.output))

import io
import json
import os
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from fastapi.testclient import TestClient

from app.errors import APIError
from app.main import app
from app.translation import _split_text, translate_text

_USER_ID = "6a1e5b64-79ed-4db4-b4ac-449a1a745103"
_REPORT_ID = "4ac28662-c706-4468-a6f1-684b9f4e3e12"
_TOKEN = "test-user-jwt"
_TEST_KEY = "local-test-sarvam-key"


class FakeGateway:
    def __init__(self) -> None:
        self.rate_limit_result = {"allowed": True, "retry_after_seconds": 0}
        self.rate_limit_calls: list[tuple[str, str]] = []
        self.rpc_calls: list[tuple[str, dict, str | None]] = []

    def get_identity(self, _token: str) -> dict:
        return {
            "user": {
                "id": _USER_ID,
                "accountStatus": "active",
                "termsAcceptedAt": "2026-01-01T00:00:00+00:00",
            }
        }

    def rpc(self, name: str, params: dict, token: str | None = None) -> list[dict]:
        if name == "consume_my_engine03_rate_limit":
            self.rate_limit_calls.append((params["p_action"], token or ""))
            return [self.rate_limit_result]
        self.rpc_calls.append((name, params, token))
        if name == "rec_get_accessible_report":
            return {
                "report_id": _REPORT_ID,
                "transcript": "Original report transcript.",
                "title": "Water interruption",
                "summary": "The water supply stops every week.",
                "original_language_code": "en-IN",
                "report_language_code": "en-IN",
                "location_text": "North Street",
                "affected_people": None,
                "required_solution": None,
            }
        if name == "rec_register_report_translation":
            return {
                "id": "5a1d5b64-79ed-4db4-b4ac-449a1a745103",
                "report_id": params["p_report_id"],
                "language_code": params["p_language_code"],
            }
        raise AssertionError("Unexpected RPC call.")


class TranslationTests(unittest.TestCase):
    def test_splits_long_text_without_losing_characters(self) -> None:
        text = ("word " * 900).strip()
        chunks = _split_text(text)

        self.assertEqual("".join(chunks), text)
        self.assertTrue(all(0 < len(chunk) <= 2000 for chunk in chunks))

    def test_short_text_translates_with_official_request_shape(self) -> None:
        gateway = FakeGateway()
        with (
            patch("app.api.create_gateway", return_value=gateway),
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.translation.urlopen",
                return_value=io.BytesIO(
                    json.dumps({"translated_text": "வணக்கம்"}).encode("utf-8")
                ),
            ) as mocked_urlopen,
        ):
            response = TestClient(app).post(
                "/v1/translate",
                headers={"Authorization": f"Bearer {_TOKEN}"},
                json={
                    "text": "Hello",
                    "source_language_code": "en-IN",
                    "target_language_code": "ta-IN",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["translated_text"], "வணக்கம்")
        self.assertEqual(gateway.rate_limit_calls, [("text_translate", _TOKEN)])
        request = mocked_urlopen.call_args.args[0]
        self.assertEqual(request.full_url, "https://api.sarvam.ai/translate")
        self.assertEqual(
            json.loads(request.data),
            {
                "input": "Hello",
                "source_language_code": "en-IN",
                "target_language_code": "ta-IN",
                "model": "sarvam-translate:v1",
            },
        )
        request_headers = {
            name.lower(): value for name, value in request.header_items()
        }
        self.assertEqual(request_headers["api-subscription-key"], _TEST_KEY)

    def test_rejects_unauthenticated_and_invalid_language_requests(self) -> None:
        client = TestClient(app)
        unauthenticated = client.post(
            "/v1/translate",
            json={
                "text": "Hello",
                "source_language_code": "en-IN",
                "target_language_code": "ta-IN",
            },
        )
        invalid = client.post(
            "/v1/translate",
            headers={"Authorization": f"Bearer {_TOKEN}"},
            json={
                "text": "Hello",
                "source_language_code": "unknown",
                "target_language_code": "ta-IN",
            },
        )

        self.assertEqual(unauthenticated.status_code, 401)
        self.assertEqual(invalid.status_code, 400)

    def test_same_language_does_not_call_provider_or_consume_translation_limit(
        self,
    ) -> None:
        gateway = FakeGateway()
        with (
            patch("app.api.create_gateway", return_value=gateway),
            patch("app.translation.urlopen") as mocked_urlopen,
        ):
            response = TestClient(app).post(
                "/v1/translate",
                headers={"Authorization": f"Bearer {_TOKEN}"},
                json={
                    "text": "தமிழ் உரை",
                    "source_language_code": "ta-IN",
                    "target_language_code": "ta-IN",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["translated_text"], "தமிழ் உரை")
        self.assertEqual(gateway.rate_limit_calls, [])
        mocked_urlopen.assert_not_called()

    def test_rate_limit_and_provider_quota_are_explicit(self) -> None:
        gateway = FakeGateway()
        gateway.rate_limit_result = {
            "allowed": False,
            "retry_after_seconds": 31,
        }
        with (
            patch("app.api.create_gateway", return_value=gateway),
            patch("app.translation.urlopen") as mocked_urlopen,
        ):
            limited = TestClient(app).post(
                "/v1/translate",
                headers={"Authorization": f"Bearer {_TOKEN}"},
                json={
                    "text": "Hello",
                    "source_language_code": "en-IN",
                    "target_language_code": "ta-IN",
                },
            )
        self.assertEqual(limited.status_code, 429)
        self.assertEqual(limited.headers["retry-after"], "31")
        mocked_urlopen.assert_not_called()

        error = HTTPError(
            "https://api.sarvam.ai/translate",
            429,
            "Quota exceeded",
            {"Retry-After": "55"},
            io.BytesIO(b""),
        )
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch("app.translation.urlopen", side_effect=error),
        ):
            with self.assertRaises(APIError) as context:
                translate_text("Hello", "en-IN", "ta-IN")
        self.assertEqual(context.exception.code, "sarvam_quota_exceeded")
        self.assertEqual(context.exception.headers.get("Retry-After"), "55")

    def test_on_demand_report_translation_preserves_original_and_saves_version(
        self,
    ) -> None:
        gateway = FakeGateway()
        with (
            patch("app.api.create_gateway", return_value=gateway),
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.translation.urlopen",
                side_effect=lambda *_args, **_kwargs: io.BytesIO(
                    b'{"translated_text":"translated text"}'
                ),
            ) as mocked_urlopen,
        ):
            response = TestClient(app).post(
                f"/v1/reports/{_REPORT_ID}/translations",
                headers={"Authorization": f"Bearer {_TOKEN}"},
                json={"target_language_code": "ta-IN"},
            )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["language_code"], "ta-IN")
        self.assertEqual(mocked_urlopen.call_count, 3)
        self.assertEqual(
            gateway.rpc_calls[-1][0], "rec_register_report_translation"
        )
        self.assertEqual(
            gateway.rpc_calls[-1][1]["p_translated_transcript"],
            "translated text",
        )
        self.assertEqual(gateway.rpc_calls[-1][2], _TOKEN)

    @unittest.skipUnless(
        os.getenv("WHISP_LIVE_SARVAM_TESTS") == "1"
        and bool(os.getenv("SARVAM_API_KEY", "").strip()),
        "Set WHISP_LIVE_SARVAM_TESTS=1 and configure SARVAM_API_KEY for live tests.",
    )
    def test_live_sarvam_english_to_tamil_translation(self) -> None:
        gateway = FakeGateway()
        with patch("app.api.create_gateway", return_value=gateway):
            response = TestClient(app).post(
                "/v1/translate",
                headers={"Authorization": f"Bearer {_TOKEN}"},
                json={
                    "text": "The water supply is interrupted every week.",
                    "source_language_code": "en-IN",
                    "target_language_code": "ta-IN",
                },
            )

        self.assertEqual(response.status_code, 200)
        translated = response.json()["translated_text"]
        self.assertTrue(translated.strip())
        self.assertNotEqual(
            translated.strip(), "The water supply is interrupted every week."
        )

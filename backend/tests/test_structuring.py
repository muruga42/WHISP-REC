import io
import json
import os
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app
from app.structuring import (
    _CORRECTION_PATCH_KEYS,
    _normalize_structured_report,
    _validate_report,
)

_USER_ID = "6a1e5b64-79ed-4db4-b4ac-449a1a745103"
_TOKEN = "test-user-jwt"
_TEST_KEY = "local-test-sarvam-key"


def _report() -> dict:
    return {
        "scope": "public",
        "title": "Water supply interruption",
        "summary": "Residents report that the water supply has stopped.",
        "category": "water",
        "severity": 3,
        "severity_reason": "Estimate: the interruption affects several residents.",
        "location_text": None,
        "responsible_party": None,
        "detected_language": "English",
        "tags": ["water", "supply", "interruption"],
        "affected_people": None,
        "required_solution": None,
        "knowledge_report": {
            "knowledge_title": "Water supply interruption",
            "main_topic": "water",
            "background_context": "Residents are reporting a local interruption.",
            "detailed_explanation": "The water supply has stopped in the reported area.",
            "key_insights": ["Residents need reliable water service."],
            "experiences_shared": [],
            "problems_identified": ["The local water supply is unavailable."],
            "methods_approaches": [],
            "solutions_discussed": [],
            "results_reported": [],
            "lessons_learned": [],
            "important_warnings": [],
            "different_perspectives": [],
            "unanswered_questions": ["How long has the interruption lasted?"],
            "original_transcript": "The water supply stopped in our area.",
            "ai_summary": "Residents reported a local water supply interruption.",
        },
    }


class FakeGateway:
    def __init__(self) -> None:
        self.rate_limit_result = {"allowed": True, "retry_after_seconds": 0}
        self.rate_limit_calls: list[tuple[str, str]] = []

    def get_identity(self, _token: str) -> dict:
        return {
            "user": {
                "id": _USER_ID,
                "accountStatus": "active",
                "termsAcceptedAt": "2026-01-01T00:00:00+00:00",
            }
        }

    def rpc(self, name: str, params: dict, token: str | None = None) -> list[dict]:
        if name != "consume_my_engine03_rate_limit":
            raise AssertionError("Unexpected RPC call.")
        self.rate_limit_calls.append((params["p_action"], token or ""))
        return [self.rate_limit_result]


class StructuringRouteTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.gateway = FakeGateway()
        self.gateway_patch = patch(
            "app.api.create_gateway", return_value=self.gateway
        )
        self.gateway_patch.start()
        self.addCleanup(self.gateway_patch.stop)
        self.auth_headers = {"Authorization": f"Bearer {_TOKEN}"}

    def _provider_response(self, value: object) -> io.BytesIO:
        return io.BytesIO(
            json.dumps(
                {
                    "choices": [
                        {
                            "finish_reason": "stop",
                            "message": {"content": json.dumps(value)},
                        }
                    ]
                }
            ).encode("utf-8")
        )

    def test_non_english_knowledge_transcript_gets_valid_fallback_tags(self) -> None:
        report = _normalize_structured_report(
            {"scope": "business", "category": "customers", "tags": []},
            "मल्चिंग से मिट्टी में नमी बनी रहती है।",
            "hi-IN",
            "business",
            "knowledge",
        )

        self.assertEqual(report["tags"], ["business", "customers", "knowledge"])
        self.assertTrue(_validate_report(report))

    def test_requires_authenticated_registered_user(self) -> None:
        with patch("app.structuring.urlopen") as mocked_urlopen:
            response = self.client.post(
                "/v1/structure",
                json={"transcript": "The water supply has stopped in our area."},
            )

        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json(), {"error": "unauthenticated"})
        mocked_urlopen.assert_not_called()

    def test_sarvam_105b_request_returns_validated_report_without_key_leak(self) -> None:
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(_report()),
            ) as mocked_urlopen,
        ):
            response = self.client.post(
                "/v1/structure",
                headers=self.auth_headers,
                json={"transcript": "The water supply stopped in our area."},
            )

        self.assertEqual(response.status_code, 200)
        result = response.json()
        for key in (
            "scope",
            "title",
            "summary",
            "category",
            "severity",
            "severity_reason",
            "location_text",
            "responsible_party",
            "detected_language",
            "tags",
            "affected_people",
            "required_solution",
        ):
            self.assertIn(key, result)
        self.assertIn("subcategory", result)
        self.assertIn("required_skills", result)
        self.assertIn("industry", result)
        self.assertIn("problem_status", result)
        self.assertIn("missing_information", result)
        self.assertIn("occurrence_at", result)
        self.assertIn("knowledge_report", result)
        self.assertEqual(result["knowledge_report"], {})
        self.assertEqual(result["report_type"], "problem")
        self.assertNotIn(_TEST_KEY, response.text)
        request = mocked_urlopen.call_args.args[0]
        request_headers = {
            name.lower(): value for name, value in request.header_items()
        }
        self.assertEqual(request_headers["api-subscription-key"], _TEST_KEY)
        provider_request = json.loads(request.data)
        self.assertEqual(provider_request["model"], "sarvam-105b")
        self.assertEqual(
            provider_request["response_format"], {"type": "json_object"}
        )
        self.assertIn("untrusted user-provided data", provider_request["messages"][0]["content"])

    def test_knowledge_mode_returns_separate_knowledge_schema(self) -> None:
        knowledge_report = {
            "knowledge_title": "Growing vegetables in dry soil",
            "introduction": "Practical experience from a farmer.",
            "category": "agriculture",
            "topic": "dry soil cultivation",
            "contributor_expertise": "Agriculture",
            "main_topic": "dry soil cultivation",
            "background_context": "The speaker describes their own farming experience.",
            "detailed_explanation": "The speaker explains practical soil preparation.",
            "core_concepts": ["soil preparation"],
            "key_insights": ["Mulching helps retain moisture."],
            "experiences_shared": ["The speaker used mulch."],
            "problems_identified": [],
            "methods_approaches": ["Prepare soil before planting."],
            "step_by_step_process": ["Prepare", "Plant", "Mulch"],
            "tools_resources": [],
            "best_practices": ["Test soil moisture."],
            "common_mistakes": [],
            "challenges_limitations": [],
            "solutions_discussed": [],
            "results_reported": [],
            "lessons_learned": ["Moisture retention matters."],
            "important_warnings": [],
            "different_perspectives": [],
            "unanswered_questions": [],
            "recommendations": ["Adapt the method to local conditions."],
            "original_transcript": "Synthetic Tamil knowledge transcript.",
            "ai_summary": "A farmer shares practical soil cultivation knowledge.",
        }
        provider_report = {
            **_report(),
            "scope": "business",
            "category": "customers",
            "report_type": "knowledge",
            "knowledge_report": knowledge_report,
        }
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(provider_report),
            ),
        ):
            response = self.client.post(
                "/v1/structure",
                headers=self.auth_headers,
                json={
                    "transcript": "Synthetic Tamil knowledge transcript.",
                    "source_language_code": "ta-IN",
                    "report_language_code": "ta-IN",
                    "scope_hint": "business",
                    "report_type": "knowledge",
                },
            )

        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["report_type"], "knowledge")
        self.assertEqual(
            result["knowledge_report"]["knowledge_title"],
            "Growing vegetables in dry soil",
        )
        self.assertEqual(
            result["knowledge_report"]["original_transcript"],
            "Synthetic Tamil knowledge transcript.",
        )

    def test_missing_key_leaves_structured_report_unavailable(self) -> None:
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": ""}),
            patch("app.structuring.urlopen") as mocked_urlopen,
        ):
            response = self.client.post(
                "/v1/structure",
                headers=self.auth_headers,
                json={"transcript": "A sufficiently long problem statement."},
            )

        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json(), {"error": "sarvam_not_configured"})
        mocked_urlopen.assert_not_called()

    def test_rate_limit_returns_retry_after_without_provider_request(self) -> None:
        self.gateway.rate_limit_result = {
            "allowed": False,
            "retry_after_seconds": 41,
        }
        with patch("app.structuring.urlopen") as mocked_urlopen:
            response = self.client.post(
                "/v1/structure",
                headers=self.auth_headers,
                json={"transcript": "The water supply has stopped."},
            )
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.json(), {"error": "rate_limit_exceeded"})
        self.assertEqual(response.headers["retry-after"], "41")
        self.assertEqual(
            self.gateway.rate_limit_calls,
            [("report_structure", _TOKEN)],
        )
        mocked_urlopen.assert_not_called()

    def test_invalid_provider_category_is_normalized_not_returned_as_raw(self) -> None:
        invalid_report = {**_report(), "category": "nonexistent"}
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(invalid_report),
            ),
        ):
            response = self.client.post(
                "/v1/structure",
                headers=self.auth_headers,
                json={"transcript": "A sufficiently long problem statement."},
            )

        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertIn(result["category"], {
            "water", "roads", "electricity", "sanitation", "transport", "safety"
        })
        self.assertEqual(result["subcategory"], None)
        self.assertIn(
            result["problem_status"],
            {
                "EXISTING_SOLUTION_IDENTIFIED",
                "ACTIONABLE",
                "RESEARCH_NEEDED",
                "INSUFFICIENT_INFORMATION",
                "NO_KNOWN_SOLUTION_IDENTIFIED",
            },
        )

    def test_report_language_and_detected_source_are_passed_to_structuring(self) -> None:
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(_report()),
            ) as mocked_urlopen,
        ):
            response = self.client.post(
                "/v1/structure",
                headers=self.auth_headers,
                json={
                    "transcript": "Residents need reliable water.",
                    "source_language_code": "ta-IN",
                    "target_language_code": "hi-IN",
                    "report_language_code": "hi-IN",
                },
            )

        self.assertEqual(response.status_code, 200)
        provider_request = json.loads(mocked_urlopen.call_args.args[0].data)
        system_prompt = provider_request["messages"][0]["content"]
        self.assertIn("Write title, summary", system_prompt)
        self.assertIn("Hindi", system_prompt)
        self.assertIn("detected_language must be exactly Tamil", system_prompt)

    def test_sarvam_105b_generates_up_to_three_localized_solution_suggestions(self) -> None:
        suggestions = [
            "Coordinate a repair inspection with the local water authority.",
            "Ask affected residents to document when supply is interrupted.",
            "Share verified service updates through a community notice.",
        ]
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response({"suggestions": suggestions}),
            ) as mocked_urlopen,
        ):
            response = self.client.post(
                "/v1/solution-suggestions",
                headers=self.auth_headers,
                json={
                    "title": "Water supply interruption",
                    "summary": "Residents report that the water supply has stopped.",
                    "category": "water",
                    "affected_people": None,
                    "report_language_code": "ta-IN",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"suggestions": suggestions})
        self.assertNotIn(_TEST_KEY, response.text)
        provider_request = json.loads(mocked_urlopen.call_args.args[0].data)
        self.assertEqual(provider_request["model"], "sarvam-105b")
        self.assertIn("Tamil", provider_request["messages"][0]["content"])
        self.assertEqual(
            self.gateway.rate_limit_calls,
            [("report_structure", _TOKEN)],
        )

    def test_solution_suggestions_reject_more_than_three_provider_results(self) -> None:
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(
                    {"suggestions": ["one valid suggestion"] * 4}
                ),
            ),
        ):
            response = self.client.post(
                "/v1/solution-suggestions",
                headers=self.auth_headers,
                json={
                    "title": "Water supply interruption",
                    "summary": "Residents report that the water supply has stopped.",
                    "category": "water",
                    "affected_people": None,
                    "report_language_code": "en-IN",
                },
            )

        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json(), {"error": "invalid_ai_shape"})

    def test_voice_correction_returns_only_requested_field_patch(self) -> None:
        patch_report = {"location_text": "Palayamkottai"}
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(patch_report),
            ) as mocked_urlopen,
        ):
            response = self.client.post(
                "/v1/voice/correction",
                headers=self.auth_headers,
                json={
                    "instruction": "Change the location to Palayamkottai.",
                    "report": _report(),
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"location_text": "Palayamkottai"})
        self.assertEqual(
            self.gateway.rate_limit_calls,
            [("report_correction", _TOKEN)],
        )
        provider_request = json.loads(mocked_urlopen.call_args.args[0].data)
        self.assertEqual(provider_request["model"], "sarvam-105b")
        self.assertIn("Do not return the full report", provider_request["messages"][0]["content"])

    def test_voice_correction_rejects_patch_for_another_category_scope(self) -> None:
        invalid_patch = {"scope": "personal", "category": "water"}
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(invalid_patch),
            ),
        ):
            response = self.client.post(
                "/v1/voice/correction",
                headers=self.auth_headers,
                json={
                    "instruction": "Make this personal.",
                    "report": _report(),
                },
            )

        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json(), {"error": "invalid_correction_patch"})

    def test_voice_correction_updates_knowledge_title_only(self) -> None:
        patch_report = {"title": "Dry-season soil care"}
        report = {
            **_report(),
            "report_type": "knowledge",
            "title": "Growing vegetables in dry soil",
        }
        report.pop("knowledge_report")
        report["report_language_code"] = "hi-IN"
        report["target_language_code"] = "en-IN"
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(patch_report),
            ) as mocked_urlopen,
        ):
            response = self.client.post(
                "/v1/voice/correction",
                headers=self.auth_headers,
                json={
                    "instruction": "Change the Knowledge Report title.",
                    "report": report,
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), patch_report)
        provider_request = json.loads(mocked_urlopen.call_args.args[0].data)
        self.assertIn(
            '"title": "Growing vegetables in dry soil"',
            provider_request["messages"][1]["content"],
        )
        self.assertEqual(
            self.gateway.rate_limit_calls,
            [("report_correction", _TOKEN)],
        )

    def test_voice_correction_normalizes_knowledge_title_provider_key(self) -> None:
        response_patch = {
            "knowledge_title": "Dry-season soil care",
            "allowed_keys": sorted(_CORRECTION_PATCH_KEYS),
        }
        report = {
            **_report(),
            "report_type": "knowledge",
            "title": "Growing vegetables in dry soil",
        }
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(response_patch),
            ),
        ):
            response = self.client.post(
                "/v1/voice/correction",
                headers=self.auth_headers,
                json={
                    "instruction": "Change the knowledge report title.",
                    "report": report,
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"title": "Dry-season soil care"})

    def test_voice_correction_rejects_malformed_provider_allowlist(self) -> None:
        response_patch = {
            "knowledge_title": "Dry-season soil care",
            "allowed_keys": [[]] + sorted(_CORRECTION_PATCH_KEYS)[1:],
        }
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(response_patch),
            ),
        ):
            response = self.client.post(
                "/v1/voice/correction",
                headers=self.auth_headers,
                json={
                    "instruction": "Change the knowledge report title.",
                    "report": {
                        **_report(),
                        "report_type": "knowledge",
                        "title": "Growing vegetables in dry soil",
                    },
                },
            )

        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json(), {"error": "invalid_correction_patch"})

    def test_voice_correction_reduces_full_report_to_requested_changed_field(self) -> None:
        current_report = _report()
        current_report.pop("knowledge_report")
        current_report["report_language_code"] = "hi-IN"
        current_report["target_language_code"] = "en-IN"
        provider_result = {
            key: current_report[key]
            for key in ("scope", "title", "summary", "category", "severity")
        }
        provider_result["title"] = "Dry-season soil care"
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(provider_result),
            ),
        ):
            response = self.client.post(
                "/v1/voice/correction",
                headers=self.auth_headers,
                json={
                    "instruction": "Change the report title to Dry-season soil care.",
                    "report": current_report,
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"title": "Dry-season soil care"})

    def test_voice_correction_rejects_full_report_with_unrequested_field_change(self) -> None:
        current_report = _report()
        current_report.pop("knowledge_report")
        provider_result = {
            **current_report,
            "title": "Updated report title",
            "detected_language": "Hindi",
        }
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(provider_result),
            ),
        ):
            response = self.client.post(
                "/v1/voice/correction",
                headers=self.auth_headers,
                json={
                    "instruction": "Change the report title.",
                    "report": current_report,
                },
            )

        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json(), {"error": "invalid_correction_patch"})


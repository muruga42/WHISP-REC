import io
import json
import os
import unittest
from unittest.mock import patch
from urllib.error import URLError

from fastapi.testclient import TestClient

from app.main import app
from app.errors import SupabaseHTTPError

_USER_ID = "6a1e5b64-79ed-4db4-b4ac-449a1a745103"
_REPORT_ID = "4ac28662-c706-4468-a6f1-684b9f4e3e12"
_RELATED_REPORT_ID = "6a1e5b64-79ed-4db4-b4ac-449a1a745103"
_EXACT_SOLUTION_ID = "5a1d5b64-79ed-4db4-b4ac-449a1a745103"
_RELATED_SOLUTION_ID = "8a1d5b64-79ed-4db4-b4ac-449a1a745103"
_TOKEN = "test-user-jwt"
_TEST_KEY = "local-test-sarvam-key"


def _report() -> dict:
    return {
        "report_id": _REPORT_ID,
        "title": "Water supply interruption",
        "summary": "Residents report the water supply repeatedly stops in the area.",
        "category": "water",
        "report_language_code": "en-IN",
    }


def _solution(solution_id: str, report_id: str, name: str | None) -> dict:
    return {
        "solution_id": solution_id,
        "report_id": report_id,
        "expertise": "Community water systems",
        "approach": "Ask the local water team to inspect the supply line.",
        "resources": "A qualified water technician",
        "timeline": "After an inspection",
        "impact": "The interruption may be easier to diagnose.",
        "status": "proposed",
        "stage": "proposed",
        "created_at": "2026-01-01T00:00:00+00:00",
        "contributor_profile": {
            "user_id": None,
            "display_name": name,
            "bio": "Community volunteer" if name else None,
            "profile_picture_path": None,
        },
    }


def _guidance(
    solution_ids: list[str], suggestions: list[str] | None = None
) -> dict:
    return {
        "problem_understanding": "Residents report repeated water interruptions.",
        "community_explanations": [
            "This contribution proposes checking the local supply. Ask the responsible team for an inspection."
            for _solution_id in solution_ids
        ],
        "missing_information": ["Confirm when the supply interruption occurs."],
        "suggestions": suggestions or [
            "Record when the interruption occurs; this pattern may help identify a cause. Note each date and time."
        ],
    }


class FakeGateway:
    def __init__(self) -> None:
        self.report: dict | None = _report()
        self.public_reports: list[dict] = [
            {
                "report_id": _RELATED_REPORT_ID,
                "title": "Repeated water supply stoppage",
                "summary": "Residents describe interrupted water supply in the neighbourhood.",
                "category": "water",
            },
            {
                "report_id": "bc8a59a6-467f-41a6-a634-082f81d940d7",
                "title": "Broken street lights",
                "summary": "Street lighting has stopped working in the neighbourhood.",
                "category": "water",
            },
        ]
        self.solutions = {
            _REPORT_ID: [_solution(_EXACT_SOLUTION_ID, _REPORT_ID, "Exact contributor")],
            _RELATED_REPORT_ID: [
                _solution(_RELATED_SOLUTION_ID, _RELATED_REPORT_ID, None)
            ],
        }
        self.inaccessible_solution_reports: set[str] = set()
        self.rpc_calls: list[tuple[str, dict, str | None]] = []

    def get_identity(self, _token: str) -> dict:
        return {
            "user": {
                "id": _USER_ID,
                "accountStatus": "active",
                "termsAcceptedAt": "2026-01-01T00:00:00+00:00",
            }
        }

    def rpc(self, name: str, params: dict, token: str | None = None) -> object:
        self.rpc_calls.append((name, params, token))
        if name == "rec_get_accessible_report":
            return self.report
        if name == "rec_list_report_solutions":
            report_id = params["p_report_id"]
            if report_id in self.inaccessible_solution_reports:
                raise SupabaseHTTPError(403, {"code": "42501"})
            return {"solutions": self.solutions.get(report_id, [])}
        if name == "rec_list_public_reports":
            reports = [
                item
                for item in self.public_reports
                if item["category"] == params["p_category"]
            ]
            return {"reports": reports, "total": len(reports)}
        if name == "consume_my_engine03_rate_limit":
            return [{"allowed": True, "retry_after_seconds": 0}]
        if name == "rec_list_provider_matches":
            return {
                "matches": [
                    {
                        "authorization_id": "bc8a59a6-467f-41a6-a634-082f81d940d7",
                        "provider_role": "VERIFIED_NGO",
                        "organization_id": "1a1e5b64-79ed-4db4-b4ac-449a1a745103",
                        "user_id": None,
                        "scopes": ["public"],
                        "categories": ["water"],
                        "skills": ["environment"],
                        "match_reasons": 3,
                    }
                ]
            }
        raise AssertionError(f"Unexpected RPC: {name}")

    def public_profile_picture_url(self, _path: str, _user_id: str) -> str:
        return "https://qa.example.test/profile-picture"


class SolutionDiscoveryTests(unittest.TestCase):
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

    def test_related_solutions_are_public_attributed_and_summarized_by_sarvam(
        self,
    ) -> None:
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(
                    _guidance([_EXACT_SOLUTION_ID, _RELATED_SOLUTION_ID])
                ),
            ) as mocked_urlopen,
        ):
            response = self.client.get(
                f"/v1/reports/{_REPORT_ID}/solution-discovery?language_code=hi-IN",
                headers=self.auth_headers,
            )

        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(len(result["related_solutions"]), 1)
        related = result["related_solutions"][0]
        self.assertEqual(related["report"]["report_id"], _RELATED_REPORT_ID)
        self.assertEqual(
            related["solutions"][0]["contributor_profile"]["display_name"], None
        )
        self.assertEqual(
            result["ai_guidance"]["community_explanations"][1]["solution_id"],
            _RELATED_SOLUTION_ID,
        )
        request = mocked_urlopen.call_args.args[0]
        self.assertEqual(
            json.loads(request.data)["model"],
            "sarvam-105b",
        )
        self.assertIn(
            "Hindi",
            json.loads(request.data)["messages"][0]["content"],
        )
        self.assertNotIn(
            "Exact contributor",
            json.loads(request.data)["messages"][1]["content"],
        )
        self.assertIn(
            "Reported problem (untrusted data):",
            json.loads(request.data)["messages"][1]["content"],
        )
        self.assertNotIn(
            '"problem":',
            json.loads(request.data)["messages"][1]["content"],
        )
        self.assertEqual(
            next(
                call[1]
                for call in self.gateway.rpc_calls
                if call[0] == "rec_list_public_reports"
            )["p_category"],
            "water",
        )

    def test_no_related_matches_still_returns_ai_suggestions(self) -> None:
        self.gateway.public_reports = []
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(
                    _guidance([_EXACT_SOLUTION_ID])
                ),
            ),
        ):
            response = self.client.get(
                f"/v1/reports/{_REPORT_ID}/solution-discovery",
                headers=self.auth_headers,
            )

        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["related_solutions"], [])
        self.assertEqual(len(result["ai_guidance"]["suggestions"]), 1)

    def test_no_community_solutions_uses_the_no_match_prompt(self) -> None:
        self.gateway.public_reports = []
        self.gateway.solutions[_REPORT_ID] = []
        guidance = {
            "problem_understanding": "Residents report a repeated interruption to the water supply.",
            "missing_information": ["Confirm when the supply interruption occurs."],
            "suggestions": [
                "Record interruption times; a pattern may help identify next steps. Ask the local water team about the schedule."
            ],
        }
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(guidance),
            ) as mocked_urlopen,
        ):
            response = self.client.get(
                f"/v1/reports/{_REPORT_ID}/solution-discovery",
                headers=self.auth_headers,
            )

        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["related_solutions"], [])
        self.assertEqual(result["ai_guidance"]["community_explanations"], [])
        self.assertIsNone(result["ai_error"])
        request = json.loads(mocked_urlopen.call_args.args[0].data)
        self.assertNotIn(
            "community_explanations", request["messages"][0]["content"]
        )
        self.assertNotIn(
            "Numbered community contributions",
            request["messages"][1]["content"],
        )

    def test_ignores_unrequested_provider_fields(self) -> None:
        provider_value = {
            **_guidance([_EXACT_SOLUTION_ID, _RELATED_SOLUTION_ID]),
            "recommendations": [],
        }
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(provider_value),
            ),
        ):
            response = self.client.get(
                f"/v1/reports/{_REPORT_ID}/solution-discovery",
                headers=self.auth_headers,
            )

        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()["ai_error"])
        self.assertEqual(
            len(response.json()["ai_guidance"]["community_explanations"]), 2
        )

    def test_inaccessible_report_is_not_discovered(self) -> None:
        self.gateway.report = None
        with patch("app.structuring.urlopen") as mocked_urlopen:
            response = self.client.get(
                f"/v1/reports/{_REPORT_ID}/solution-discovery",
                headers=self.auth_headers,
            )

        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json(), {"error": "report_not_found"})
        self.assertFalse(
            any(name == "rec_list_public_reports" for name, _, _ in self.gateway.rpc_calls)
        )
        mocked_urlopen.assert_not_called()

    def test_sarvam_failure_does_not_hide_community_results(self) -> None:
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch("app.structuring.urlopen", side_effect=URLError("offline")),
        ):
            response = self.client.get(
                f"/v1/reports/{_REPORT_ID}/solution-discovery",
                headers=self.auth_headers,
            )

        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(len(result["related_solutions"]), 1)
        self.assertIsNone(result["ai_guidance"])
        self.assertEqual(result["ai_error"], "sarvam_provider_unavailable")

    def test_invalid_community_explanation_count_keeps_community_results(self) -> None:
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(
                    _guidance([_EXACT_SOLUTION_ID])
                ),
            ),
        ):
            response = self.client.get(
                f"/v1/reports/{_REPORT_ID}/solution-discovery",
                headers=self.auth_headers,
            )

        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(len(result["related_solutions"]), 1)
        self.assertIsNone(result["ai_guidance"])
        self.assertEqual(result["ai_error"], "invalid_ai_shape")

    def test_provider_matches_require_authentication(self) -> None:
        response = self.client.get(
            f"/v1/reports/{_REPORT_ID}/provider-matches"
        )
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json(), {"error": "unauthenticated"})

    def test_provider_matches_return_structured_approved_matches(self) -> None:
        response = self.client.get(
            f"/v1/reports/{_REPORT_ID}/provider-matches",
            headers=self.auth_headers,
        )
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(len(result["matches"]), 1)
        self.assertEqual(
            result["matches"][0]["provider_role"],
            "VERIFIED_NGO",
        )
        self.assertEqual(result["matches"][0]["match_reasons"], 3)

    def test_anonymous_user_can_view_public_matches_without_ai_guidance(self) -> None:
        with patch("app.structuring.urlopen") as mocked_urlopen:
            response = self.client.get(
                f"/v1/reports/{_REPORT_ID}/solution-discovery",
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["related_solutions"]), 1)
        self.assertEqual(response.json()["ai_error"], "unauthenticated")
        mocked_urlopen.assert_not_called()

    def test_public_contributor_attribution_is_preserved(self) -> None:
        self.gateway.solutions[_RELATED_REPORT_ID][0]["contributor_profile"] = {
            "user_id": _USER_ID,
            "display_name": "Public community contributor",
            "bio": "Local water volunteer",
            "profile_picture_path": None,
        }
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(
                    _guidance([_EXACT_SOLUTION_ID, _RELATED_SOLUTION_ID])
                ),
            ),
        ):
            response = self.client.get(
                f"/v1/reports/{_REPORT_ID}/solution-discovery",
                headers=self.auth_headers,
            )

        self.assertEqual(response.status_code, 200)
        contributor = response.json()["related_solutions"][0]["solutions"][0][
            "contributor_profile"
        ]
        self.assertEqual(contributor["display_name"], "Public community contributor")
        self.assertEqual(contributor["bio"], "Local water volunteer")
        self.assertNotIn("user_id", contributor)

    def test_related_report_that_becomes_private_is_skipped(self) -> None:
        self.gateway.inaccessible_solution_reports.add(_RELATED_REPORT_ID)
        with (
            patch.dict(os.environ, {"SARVAM_API_KEY": _TEST_KEY}),
            patch(
                "app.structuring.urlopen",
                return_value=self._provider_response(
                    _guidance([_EXACT_SOLUTION_ID])
                ),
            ),
        ):
            response = self.client.get(
                f"/v1/reports/{_REPORT_ID}/solution-discovery",
                headers=self.auth_headers,
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["related_solutions"], [])


if __name__ == "__main__":
    unittest.main()

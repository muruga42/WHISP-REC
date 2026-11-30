import base64
import io
import json
import unittest
import wave
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.errors import SupabaseHTTPError
from app.main import app
from app.supabase import SupabaseConfig, SupabaseGateway

_USER_ID = "6a1e5b64-79ed-4db4-b4ac-449a1a745103"
_CLUSTER_ID = "01b4a1ef-7434-46db-8132-04aa81e0d1db"
_REPORT_ID = "4ac28662-c706-4468-a6f1-684b9f4e3e12"
_TOKEN = "test-user-jwt"


def _wav_audio(duration_ms: int = 1200) -> bytes:
    sample_rate = 8000
    sample_count = sample_rate * duration_ms // 1000
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as audio_file:
        audio_file.setnchannels(1)
        audio_file.setsampwidth(2)
        audio_file.setframerate(sample_rate)
        audio_file.writeframes(b"\x00\x00" * sample_count)
    return buffer.getvalue()


def _identity(
    *,
    account_status: str = "active",
    accepted_terms: str | None = "2026-01-01T00:00:00+00:00",
    administrator: bool = False,
) -> dict:
    roles = ["Citizen", "Administrator"] if administrator else ["Citizen"]
    return {
        "user": {
            "id": _USER_ID,
            "email": "user@example.test",
            "fullName": "Test User",
            "accountStatus": account_status,
            "termsAcceptedAt": accepted_terms,
            "createdAt": "2026-01-01T00:00:00+00:00",
        },
        "profile": {
            "profilePicture": None,
            "profilePicturePath": None,
            "preferredLanguage": "en",
            "bio": None,
            "reportingPrivacy": "private",
        },
        "roles": roles,
        "isAdministrator": administrator,
        "capabilities": ["citizen"],
    }


class FakeGateway:
    def __init__(self, identity: dict | None = None) -> None:
        self.identity = identity or _identity()
        self.rpc_calls: list[tuple[str, dict, str | None]] = []
        self.auth_calls: list[str] = []
        self.select_calls: list[tuple[str, str]] = []
        self.rpc_result: object = None
        self.rpc_error: Exception | None = None
        self.rate_limit_result = {"allowed": True, "retry_after_seconds": 0}
        self.rate_limit_calls: list[tuple[str, str]] = []
        self.recording_rows: list[dict] = []
        self.storage_uploads: list[tuple[str, str, str, str, bytes]] = []
        self.storage_downloads: dict[str, bytes] = {}
        self.storage_deletes: list[tuple[str, str, str]] = []

    def get_identity(self, token: str) -> dict | None:
        self.auth_calls.append(token)
        return self.identity

    def get_auth_user(self, token: str) -> dict:
        self.auth_calls.append(token)
        return {"id": _USER_ID}

    def select(self, table: str, token: str, query: dict) -> list[dict]:
        self.select_calls.append((table, token))
        if table == "voice_recordings":
            return [
                row
                for row in self.recording_rows
                if (
                    "user_id" not in query
                    or row["user_id"] == query["user_id"].removeprefix("eq.")
                )
                and (
                    "id" not in query
                    or row["id"] == query["id"].removeprefix("eq.")
                )
            ]
        return []

    def rpc(
        self, name: str, params: dict, token: str | None = None
    ) -> object:
        if name == "consume_my_engine03_rate_limit":
            self.rate_limit_calls.append((params["p_action"], token or ""))
            return [self.rate_limit_result]
        self.rpc_calls.append((name, params, token))
        if self.rpc_error is not None:
            raise self.rpc_error
        if name == "register_my_voice_recording":
            row = {
                "id": params["p_recording_id"],
                "user_id": self.identity["user"]["id"],
                "storage_path": params["p_storage_path"],
                "content_type": params["p_content_type"],
                "file_size_bytes": params["p_file_size_bytes"],
                "duration_ms": params["p_duration_ms"],
                "created_at": "2026-01-01T00:00:00+00:00",
            }
            self.recording_rows.append(row)
            return {
                "id": row["id"],
                "content_type": row["content_type"],
                "file_size_bytes": row["file_size_bytes"],
                "duration_ms": row["duration_ms"],
                "created_at": row["created_at"],
            }
        if name == "create_my_organization":
            return _CLUSTER_ID
        if name == "list_my_organizations":
            return self.rpc_result if self.rpc_result is not None else []
        if name == "list_organization_verification_queue":
            return self.rpc_result if self.rpc_result is not None else []
        return self.rpc_result

    def upload_storage_object(
        self, bucket: str, path: str, token: str, content_type: str, audio: bytes
    ) -> dict:
        self.storage_uploads.append((bucket, path, token, content_type, audio))
        self.storage_downloads[path] = audio
        return {"Key": f"{bucket}/{path}"}

    def download_storage_object(self, bucket: str, path: str, token: str) -> bytes:
        return self.storage_downloads[path]

    def delete_storage_object(self, bucket: str, path: str, token: str) -> None:
        self.storage_deletes.append((bucket, path, token))
        self.storage_downloads.pop(path, None)


class FastAPIRouteTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.gateway = FakeGateway()
        self.gateway_patch = patch("app.api.create_gateway", return_value=self.gateway)
        self.gateway_patch.start()
        self.addCleanup(self.gateway_patch.stop)

    def test_health_does_not_require_supabase_configuration(self) -> None:
        response = self.client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})

    def test_identity_requires_bearer_token(self) -> None:
        response = self.client.get("/v1/identity")
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json(), {"error": "unauthenticated"})
        self.assertEqual(self.gateway.auth_calls, [])

    def test_identity_returns_existing_public_contract(self) -> None:
        response = self.client.get(
            "/v1/identity", headers={"Authorization": f"Bearer {_TOKEN}"}
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), _identity())
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(self.gateway.auth_calls, [_TOKEN])

    def test_registration_rejects_bad_json_before_database_access(self) -> None:
        response = self.client.post(
            "/v1/auth/register",
            headers={"Authorization": f"Bearer {_TOKEN}"},
            content="{",
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "invalid_json"})
        self.assertEqual(self.gateway.auth_calls, [])

    def test_registration_uses_user_jwt_and_does_not_accept_owner_id(self) -> None:
        response = self.client.post(
            "/v1/auth/register",
            headers={"Authorization": f"Bearer {_TOKEN}"},
            json={
                "fullName": " Test User ",
                "roles": ["Citizen"],
                "reportingPrivacy": "private",
                "acceptedTerms": True,
                "userId": "attacker-controlled",
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"ok": True})
        self.assertEqual(
            self.gateway.rpc_calls,
            [
                (
                    "complete_my_identity_registration",
                    {
                        "p_full_name": "Test User",
                        "p_roles": ["Citizen"],
                        "p_reporting_privacy": "private",
                        "p_terms_accepted": True,
                        "p_capabilities": ["citizen"],
                    },
                    _TOKEN,
                )
            ],
        )

    def test_disabled_user_cannot_update_profile(self) -> None:
        self.gateway.identity = _identity(account_status="disabled")
        response = self.client.patch(
            "/v1/profile",
            headers={"Authorization": f"Bearer {_TOKEN}"},
            json={
                "fullName": "Test User",
                "bio": "",
                "preferredLanguage": "en",
                "reportingPrivacy": "private",
                "profilePicturePath": None,
                "roles": ["Citizen"],
            },
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json(), {"error": "account_disabled"})
        self.assertEqual(self.gateway.rpc_calls, [])

    def test_profile_update_uses_authenticated_profile_rpc(self) -> None:
        response = self.client.patch(
            "/v1/profile",
            headers={"Authorization": f"Bearer {_TOKEN}"},
            json={
                "fullName": " Test User ",
                "bio": "  A short bio.  ",
                "preferredLanguage": "en",
                "reportingPrivacy": "private",
                "profilePicturePath": f"{_USER_ID}/d26c34c5-690d-40c5-9d22-7699c7d68c21.png",
                "roles": ["Citizen"],
            },
        )
        self.assertEqual(response.status_code, 200)
        name, params, token = self.gateway.rpc_calls[0]
        self.assertEqual(name, "update_my_identity_profile")
        self.assertEqual(token, _TOKEN)
        self.assertEqual(params["p_full_name"], "Test User")
        self.assertEqual(params["p_bio"], "A short bio.")
        self.assertIsNone(params["p_capabilities"])
        self.assertNotIn("user_id", params)

    def test_registration_rejects_admin_capability_escalation(self) -> None:
        response = self.client.post(
            "/v1/auth/register",
            headers={"Authorization": f"Bearer {_TOKEN}"},
            json={
                "fullName": "Test User",
                "roles": ["Citizen"],
                "capabilities": ["citizen", "Administrator"],
                "reportingPrivacy": "private",
                "acceptedTerms": True,
            },
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "invalid_registration"})
        self.assertEqual(self.gateway.rpc_calls, [])

    def test_profile_rejects_unknown_capability_before_database_access(self) -> None:
        response = self.client.patch(
            "/v1/profile",
            headers={"Authorization": f"Bearer {_TOKEN}"},
            json={
                "fullName": "Test User",
                "bio": "",
                "preferredLanguage": "en",
                "reportingPrivacy": "private",
                "profilePicturePath": None,
                "roles": ["Citizen"],
                "capabilities": ["platform_admin"],
            },
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "invalid_profile"})
        self.assertEqual(self.gateway.rpc_calls, [])

    def test_member_organization_list_uses_authenticated_rpc(self) -> None:
        self.gateway.rpc_result = [
            {
                "id": _CLUSTER_ID,
                "name": "Community Health Network",
                "organization_type": "ngo",
                "description": "A local non-profit working with community health.",
                "website": "https://example.test",
                "region": "Jaipur",
                "verification_status": "unverified",
                "verification_submitted_at": None,
                "verification_reviewed_at": None,
                "verification_note": None,
                "member_role": "owner",
                "created_at": "2026-01-01T00:00:00+00:00",
            }
        ]
        response = self.client.get(
            "/v1/organizations",
            headers={"Authorization": f"Bearer {_TOKEN}"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["organizations"]), 1)
        self.assertEqual(
            self.gateway.rpc_calls,
            [("list_my_organizations", {}, _TOKEN)],
        )

    def test_non_admin_cannot_read_organization_verification_queue(self) -> None:
        response = self.client.get(
            "/v1/admin/organizations",
            headers={"Authorization": f"Bearer {_TOKEN}"},
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json(), {"error": "forbidden"})
        self.assertEqual(self.gateway.rpc_calls, [])

    def test_non_admin_cannot_review_organization_verification(self) -> None:
        response = self.client.post(
            f"/v1/admin/organizations/{_CLUSTER_ID}/verification",
            headers={"Authorization": f"Bearer {_TOKEN}"},
            json={"decision": "verified", "note": "Reviewed source documents"},
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json(), {"error": "forbidden"})
        self.assertEqual(self.gateway.rpc_calls, [])

    def test_profile_requires_explicit_picture_path_field(self) -> None:
        response = self.client.patch(
            "/v1/profile",
            headers={"Authorization": f"Bearer {_TOKEN}"},
            json={
                "fullName": "Test User",
                "bio": "",
                "preferredLanguage": "en",
                "reportingPrivacy": "private",
                "roles": ["Citizen"],
            },
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "invalid_profile"})
        self.assertEqual(self.gateway.rpc_calls, [])

    def test_non_admin_cannot_read_admin_users(self) -> None:
        response = self.client.get(
            "/v1/admin/users", headers={"Authorization": f"Bearer {_TOKEN}"}
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json(), {"error": "forbidden"})
        self.assertEqual(self.gateway.select_calls, [])

    def test_report_rpc_receives_user_token_and_no_owner_id(self) -> None:
        self.gateway.rpc_result = {
            "cluster_id": _CLUSTER_ID,
            "report_id": _REPORT_ID,
            "already_reported": False,
            "report_count": 1,
            "unique_contributor_count": 1,
        }
        response = self.client.post(
            "/v1/reports",
            headers={"Authorization": f"Bearer {_TOKEN}"},
            json={
                "scope": "public",
                "category": "water",
                "transcript": "Water is leaking from the road pipe.",
                "title": "Leaking water pipe",
                "summary": "A water pipe has been leaking onto the road.",
                "severity": 3,
                "severity_reason": "It wastes water and affects the road.",
                "location_text": "North Street",
                "lat": 12.5,
                "lng": 77.5,
                "responsible_party": "Water department",
                "detected_language": "English",
                "tags": ["water", "leak", "road"],
                "visibility": "community",
                "consent": True,
                "original_language_code": "ta-IN",
                "target_language_code": "hi-IN",
                "report_language_code": "hi-IN",
                "source_transcript": "Road pipe-la water leak aaguthu.",
                "translated_transcript": "सड़क की पाइप से पानी रिस रहा है।",
                "report_language_transcript": "सड़क की पाइप से पानी रिस रहा है।",
                "affected_people": "Nearby residents",
                "required_solution": "Repair the leaking pipe",
                "knowledge_report": {
                    "knowledge_title": "Leaking water pipe",
                    "main_topic": "water",
                    "background_context": "A road pipe is leaking.",
                    "detailed_explanation": "Water is leaking onto the road.",
                    "key_insights": ["The leak affects the road."],
                    "experiences_shared": [],
                    "problems_identified": ["A water pipe is leaking."],
                    "methods_approaches": [],
                    "solutions_discussed": ["Repair the leaking pipe"],
                    "results_reported": [],
                    "lessons_learned": [],
                    "important_warnings": [],
                    "different_perspectives": [],
                    "unanswered_questions": [],
                    "original_transcript": "Water is leaking from the road pipe.",
                    "ai_summary": "A water pipe is leaking onto the road.",
                },
                "evidence_files": [],
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), self.gateway.rpc_result)
        name, params, token = self.gateway.rpc_calls[0]
        self.assertEqual(name, "rec_submit_multilingual_report")
        self.assertEqual(token, _TOKEN)
        self.assertNotIn("user_id", params["p_report"])
        self.assertEqual(
            params["p_report"]["source_transcript"],
            "Road pipe-la water leak aaguthu.",
        )
        self.assertEqual(params["p_report"]["original_language_code"], "ta-IN")
        self.assertEqual(params["p_report"]["target_language_code"], "hi-IN")
        self.assertEqual(params["p_report"]["report_language_code"], "hi-IN")
        self.assertEqual(
            params["p_report"]["knowledge_report"]["knowledge_title"],
            "Leaking water pipe",
        )
        self.assertEqual(
            params["p_report"]["translated_transcript"],
            "सड़क की पाइप से पानी रिस रहा है।",
        )

    def test_public_report_list_validates_filters_and_uses_anonymous_rpc(self) -> None:
        self.gateway.rpc_result = {"reports": [], "total": 0}
        response = self.client.get(
            "/v1/reports?q=water&category=water&location=Jaipur&language=ta-IN"
        )

        self.assertEqual(response.status_code, 200)
        name, params, token = self.gateway.rpc_calls[-1]
        self.assertEqual(name, "rec_list_public_reports")
        self.assertEqual(token, None)
        self.assertEqual(params["p_query"], "water")
        self.assertEqual(params["p_category"], "water")
        self.assertEqual(params["p_location"], "Jaipur")
        self.assertEqual(params["p_language"], "ta-IN")

    def test_public_report_list_preserves_ui_contract_without_internal_fields(
        self,
    ) -> None:
        self.gateway.rpc_result = {
            "reports": [
                {
                    "report_id": _REPORT_ID,
                    "title": "Leaking water pipe",
                    "summary": "A full public description.",
                    "category": "water",
                    "location_text": "Jaipur",
                    "original_language_code": "ta-IN",
                    "report_language_code": "en-IN",
                    "status": "open",
                    "created_at": "2026-11-29T12:00:00+00:00",
                    "scope": "public",
                    "publication_status": "PUBLISHED",
                    "transcript": "private original transcript",
                    "source_transcript": "private source transcript",
                    "required_solution": "internal solution notes",
                    "missing_information": ["internal follow-up"],
                    "evidence_files": ["private-file-reference"],
                    "submitter_id": _USER_ID,
                }
            ],
            "total": 1,
        }

        response = self.client.get("/v1/reports")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["total"], 1)
        report = payload["reports"][0]
        self.assertEqual(
            set(report),
            {
                "report_id",
                "title",
                "summary",
                "category",
                "location_text",
                "original_language_code",
                "report_language_code",
                "status",
                "created_at",
            },
        )
        self.assertEqual(report["report_id"], _REPORT_ID)
        self.assertEqual(report["summary"], "A full public description.")

    def test_public_report_list_rejects_rows_missing_a_required_field(self) -> None:
        self.gateway.rpc_result = {
            "reports": [
                {
                    "report_id": _REPORT_ID,
                    "title": "Leaking water pipe",
                    "summary": "A full public description.",
                    "category": "water",
                    "original_language_code": "ta-IN",
                    "report_language_code": "en-IN",
                    "status": "open",
                    "created_at": "2026-11-29T12:00:00+00:00",
                }
            ],
            "total": 1,
        }

        response = self.client.get("/v1/reports")

        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json(), {"error": "report_discovery_failed"})

    def test_community_report_list_filters_and_projects_only_public_fields(self) -> None:
        self.gateway.rpc_result = {
            "reports": [
                {
                    "report_id": _REPORT_ID,
                    "scope": "public",
                    "title": "Leaking water pipe",
                    "description": "A full translated description.",
                    "category": "water",
                    "location_text": "Jaipur",
                    "original_language_code": "ta-IN",
                    "report_language_code": "en-IN",
                    "publication_status": "PUBLISHED",
                    "status": "resolved",
                    "created_at": "2026-11-29T12:00:00+00:00",
                    "published_at": "2026-11-29T12:30:00+00:00",
                    "transcript": "private original transcript",
                    "source_transcript": "private source transcript",
                    "required_solution": "internal solution notes",
                    "submitter_id": _USER_ID,
                    "knowledge_report": {
                        "knowledge_title": "Leaking water pipe",
                        "main_topic": "water",
                        "background_context": "A road pipe is leaking.",
                        "detailed_explanation": "Water is leaking onto the road.",
                        "key_insights": ["The leak affects the road."],
                        "experiences_shared": [],
                        "problems_identified": ["A water pipe is leaking."],
                        "methods_approaches": [],
                        "solutions_discussed": ["Repair the leaking pipe"],
                        "results_reported": [],
                        "lessons_learned": [],
                        "important_warnings": [],
                        "different_perspectives": [],
                        "unanswered_questions": [],
                        "original_transcript": "Water is leaking from the road pipe.",
                        "ai_summary": "A water pipe is leaking onto the road.",
                    },
                    "contributor_label": "Community contributor",
                }
            ],
            "total": 1,
        }
        response = self.client.get(
            "/v1/community-reports?q=water&scope=public&category=water"
            "&location=Jaipur&status=resolved&sort=oldest&limit=5&offset=2",
            headers={"Authorization": f"Bearer {_TOKEN}"},
        )

        self.assertEqual(response.status_code, 200)
        report = response.json()["reports"][0]
        self.assertEqual(
            set(report),
            {
                "report_id",
                "scope",
                "title",
                "description",
                "category",
                "location_text",
                "original_language_code",
                "report_language_code",
                "publication_status",
                "status",
                "created_at",
                "published_at",
                "knowledge_report",
                "contributor_label",
                "report_type",
            },
        )
        self.assertEqual(report["description"], "A full translated description.")
        name, params, token = self.gateway.rpc_calls[-1]
        self.assertEqual(name, "rec_list_community_reports")
        self.assertEqual(token, _TOKEN)
        self.assertEqual(
            params,
            {
                "p_query": "water",
                "p_scope": "public",
                "p_category": "water",
                "p_location": "Jaipur",
                "p_status": "resolved",
                "p_sort": "oldest",
                "p_limit": 5,
                "p_offset": 2,
            },
        )

    def test_community_report_list_rejects_nonpublic_rpc_rows(self) -> None:
        self.gateway.rpc_result = {
            "reports": [
                {
                    "report_id": _REPORT_ID,
                    "scope": "personal",
                    "title": "Private report",
                    "description": "This must never be publicly listed.",
                    "category": "health",
                    "location_text": None,
                    "original_language_code": "en-IN",
                    "report_language_code": "en-IN",
                    "publication_status": "PUBLISHED",
                    "status": "open",
                    "created_at": "2026-11-29T12:00:00+00:00",
                    "published_at": "2026-11-29T12:00:00+00:00",
                }
            ],
            "total": 1,
        }

        response = self.client.get("/v1/community-reports")

        self.assertEqual(response.status_code, 502)
        self.assertEqual(
            response.json(),
            {"error": "community_report_discovery_failed"},
        )

    def test_community_report_list_rejects_invalid_filters(self) -> None:
        for filters in (
            "?scope=private",
            "?status=hidden",
            "?sort=random",
            "?limit=51",
        ):
            with self.subTest(filters=filters):
                response = self.client.get(f"/v1/community-reports{filters}")
                self.assertEqual(response.status_code, 400)

    def test_report_detail_uses_access_control_rpc(self) -> None:
        self.gateway.rpc_result = {
            "report_id": _REPORT_ID,
            "title": "Leaking water pipe",
            "translations": [],
        }
        response = self.client.get(
            f"/v1/reports/{_REPORT_ID}",
            headers={"Authorization": f"Bearer {_TOKEN}"},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.gateway.rpc_calls[-1][0], "rec_get_accessible_report")
        self.assertEqual(self.gateway.rpc_calls[-1][2], _TOKEN)

    def test_publish_report_requires_owner_rpc_and_returns_publication_state(self) -> None:
        self.gateway.rpc_result = {
            "report_id": _REPORT_ID,
            "publication_status": "PUBLISHED",
            "published_at": "2026-11-29T12:00:00+00:00",
            "visibility": "community",
        }
        response = self.client.post(
            f"/v1/reports/{_REPORT_ID}/publish",
            headers={"Authorization": f"Bearer {_TOKEN}"},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["publication_status"], "PUBLISHED")
        self.assertEqual(self.gateway.rpc_calls[-1][0], "rec_publish_report")
        self.assertEqual(
            self.gateway.rpc_calls[-1][1],
            {"p_report_id": _REPORT_ID},
        )
        self.assertEqual(self.gateway.rpc_calls[-1][2], _TOKEN)

    def test_report_maps_rls_denial_to_not_authorized(self) -> None:
        self.gateway.rpc_error = SupabaseHTTPError(403, {"code": "42501"})
        report = {
            "scope": "public",
            "category": "water",
            "transcript": "Water is leaking from the road pipe.",
            "title": "Leaking water pipe",
            "summary": "A water pipe has been leaking onto the road.",
            "severity": 3,
            "severity_reason": "It wastes water and affects the road.",
            "location_text": "North Street",
            "lat": None,
            "lng": None,
            "responsible_party": None,
            "detected_language": "English",
            "tags": ["water", "leak", "road"],
            "visibility": "private",
            "consent": True,
        }
        response = self.client.post(
            "/v1/reports",
            headers={"Authorization": f"Bearer {_TOKEN}"},
            json=report,
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json(), {"error": "not_authorized"})

    def test_report_requires_explicit_nullable_fields(self) -> None:
        report = {
            "scope": "public",
            "category": "water",
            "transcript": "Water is leaking from the road pipe.",
            "title": "Leaking water pipe",
            "summary": "A water pipe has been leaking onto the road.",
            "severity": 3,
            "severity_reason": "It wastes water and affects the road.",
            "location_text": "North Street",
            "responsible_party": None,
            "tags": ["water", "leak", "road"],
            "detected_language": "English",
            "visibility": "private",
            "consent": True,
        }
        response = self.client.post(
            "/v1/reports",
            headers={"Authorization": f"Bearer {_TOKEN}"},
            json=report,
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "invalid_report"})
        self.assertEqual(self.gateway.rpc_calls, [])

    def test_solution_rpc_requires_registered_user_and_uses_user_jwt(self) -> None:
        self.gateway.rpc_result = {"status": "proposed", "stage": "discovered"}
        solution = {
            "cluster_id": _CLUSTER_ID,
            "expertise": "Water systems",
            "approach": "Repair the leaking pipe and inspect nearby joints.",
            "resources": "Pipe fittings and a repair crew",
            "timeline": "Within one week",
            "impact": "Reduce water loss and restore safe access.",
        }
        response = self.client.post(
            "/v1/solutions",
            headers={"Authorization": f"Bearer {_TOKEN}"},
            json=solution,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), self.gateway.rpc_result)
        self.assertEqual(
            self.gateway.rpc_calls,
            [("rec_submit_solution", {"p_solution": solution}, _TOKEN)],
        )

    def test_unregistered_user_cannot_submit_solution(self) -> None:
        self.gateway.identity = _identity(accepted_terms=None)
        response = self.client.post(
            "/v1/solutions",
            headers={"Authorization": f"Bearer {_TOKEN}"},
            json={
                "cluster_id": _CLUSTER_ID,
                "expertise": "Water systems",
                "approach": "Repair the leaking pipe and inspect nearby joints.",
                "resources": "Pipe fittings and a repair crew",
                "timeline": "Within one week",
                "impact": "Reduce water loss and restore safe access.",
            },
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json(), {"error": "registration_incomplete"})
        self.assertEqual(self.gateway.rpc_calls, [])

    def test_recording_upload_requires_registered_user_and_supported_audio(self) -> None:
        headers = {
            "Authorization": f"Bearer {_TOKEN}",
            "Content-Type": "audio/webm",
            "X-Recording-Duration-Ms": "1200",
        }
        self.gateway.identity = _identity(accepted_terms=None)
        response = self.client.post(
            "/v1/recordings", headers=headers, content=b"original-audio"
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json(), {"error": "registration_incomplete"})
        self.assertEqual(self.gateway.storage_uploads, [])

        self.gateway.identity = _identity()
        response = self.client.post(
            "/v1/recordings",
            headers={**headers, "Content-Type": "application/json"},
            content=b"original-audio",
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "invalid_recording"})
        self.assertEqual(self.gateway.storage_uploads, [])

    def test_recording_upload_stores_original_bytes_and_authenticated_metadata(self) -> None:
        audio = _wav_audio()
        response = self.client.post(
            "/v1/recordings",
            headers={
                "Authorization": f"Bearer {_TOKEN}",
                "Content-Type": "audio/wav",
                "X-Recording-Duration-Ms": "1",
            },
            content=audio,
        )
        self.assertEqual(response.status_code, 201)
        handoff = response.json()["recording"]
        self.assertEqual(handoff["content_type"], "audio/wav")
        self.assertEqual(handoff["size_bytes"], len(audio))
        self.assertEqual(handoff["duration_ms"], 1200)
        self.assertEqual(
            handoff["audio_url"],
            f"/v1/recordings/{handoff['recording_id']}/audio",
        )
        self.assertEqual(
            self.gateway.storage_uploads,
            [
                (
                    "voice-recordings",
                    f"{_USER_ID}/{handoff['recording_id']}.wav",
                    _TOKEN,
                    "audio/wav",
                    audio,
                )
            ],
        )
        name, params, token = self.gateway.rpc_calls[0]
        self.assertEqual(name, "register_my_voice_recording")
        self.assertEqual(token, _TOKEN)
        self.assertEqual(params["p_file_size_bytes"], len(audio))
        self.assertEqual(params["p_storage_path"], self.gateway.storage_uploads[0][1])
        self.assertNotIn("user_id", params)
        self.assertEqual(response.headers["cache-control"], "no-store")

    def test_recording_upload_rejects_invalid_or_mismatched_audio_before_storage(self) -> None:
        headers = {
            "Authorization": f"Bearer {_TOKEN}",
            "Content-Type": "audio/wav",
            "X-Recording-Duration-Ms": "1200",
        }
        for content_type, audio in (
            ("audio/wav", b"not an audio file"),
            ("audio/webm", _wav_audio()),
        ):
            with self.subTest(content_type=content_type):
                response = self.client.post(
                    "/v1/recordings",
                    headers={**headers, "Content-Type": content_type},
                    content=audio,
                )
                self.assertEqual(response.status_code, 422)
                self.assertEqual(
                    response.json(), {"error": "invalid_recording_audio"}
                )
        self.assertEqual(self.gateway.storage_uploads, [])

    def test_recording_upload_rejects_empty_audio(self) -> None:
        response = self.client.post(
            "/v1/recordings",
            headers={
                "Authorization": f"Bearer {_TOKEN}",
                "Content-Type": "audio/wav",
                "X-Recording-Duration-Ms": "0",
            },
            content=b"",
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "invalid_recording"})
        self.assertEqual(self.gateway.storage_uploads, [])

    def test_recording_upload_rate_limit_returns_retry_after(self) -> None:
        self.gateway.rate_limit_result = {
            "allowed": False,
            "retry_after_seconds": 37,
        }
        response = self.client.post(
            "/v1/recordings",
            headers={
                "Authorization": f"Bearer {_TOKEN}",
                "Content-Type": "audio/wav",
                "X-Recording-Duration-Ms": "1000",
            },
            content=_wav_audio(1000),
        )
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.json(), {"error": "rate_limit_exceeded"})
        self.assertEqual(response.headers["retry-after"], "37")
        self.assertEqual(
            self.gateway.rate_limit_calls,
            [("recording_upload", _TOKEN)],
        )
        self.assertEqual(self.gateway.storage_uploads, [])

    def test_recording_upload_rejects_oversize_content_length(self) -> None:
        response = self.client.post(
            "/v1/recordings",
            headers={
                "Authorization": f"Bearer {_TOKEN}",
                "Content-Type": "audio/webm",
                "X-Recording-Duration-Ms": "1000",
                "Content-Length": str(25 * 1024 * 1024 + 1),
            },
        )
        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.json(), {"error": "recording_too_large"})
        self.assertEqual(self.gateway.storage_uploads, [])

    def test_recording_upload_enforces_limit_without_content_length(self) -> None:
        with patch("app.api._RECORDING_MAX_BYTES", 8):
            response = self.client.post(
                "/v1/recordings",
                headers={
                    "Authorization": f"Bearer {_TOKEN}",
                    "Content-Type": "audio/wav",
                    "X-Recording-Duration-Ms": "1000",
                },
                content=iter((b"1234", b"56789")),
            )
        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.json(), {"error": "recording_too_large"})
        self.assertEqual(self.gateway.storage_uploads, [])

    def test_recording_metadata_failure_removes_uploaded_object(self) -> None:
        self.gateway.rpc_error = SupabaseHTTPError(500, {"code": "XX000"})
        with self.assertLogs("app.api", level="ERROR"):
            response = self.client.post(
                "/v1/recordings",
                headers={
                    "Authorization": f"Bearer {_TOKEN}",
                    "Content-Type": "audio/wav",
                    "X-Recording-Duration-Ms": "1000",
                },
                content=_wav_audio(1000),
            )
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json(), {"error": "recording_save_failed"})
        self.assertEqual(len(self.gateway.storage_uploads), 1)
        self.assertEqual(
            self.gateway.storage_deletes,
            [
                (
                    "voice-recordings",
                    self.gateway.storage_uploads[0][1],
                    _TOKEN,
                )
            ],
        )

    def test_recording_list_returns_handoff_without_storage_paths(self) -> None:
        upload = self.client.post(
            "/v1/recordings",
            headers={
                "Authorization": f"Bearer {_TOKEN}",
                "Content-Type": "audio/wav",
                "X-Recording-Duration-Ms": "500",
            },
            content=_wav_audio(500),
        )
        recording_id = upload.json()["recording"]["recording_id"]
        response = self.client.get(
            "/v1/recordings", headers={"Authorization": f"Bearer {_TOKEN}"}
        )
        self.assertEqual(response.status_code, 200)
        recording = response.json()["recordings"][0]
        self.assertEqual(recording["recording_id"], recording_id)
        self.assertEqual(recording["audio_url"], f"/v1/recordings/{recording_id}/audio")
        self.assertNotIn("storage_path", recording)
        self.assertNotIn("user_id", recording)
        self.assertEqual(response.headers["cache-control"], "no-store")

    def test_recording_audio_retrieval_returns_exact_bytes_and_private_headers(self) -> None:
        audio = _wav_audio(340)
        upload = self.client.post(
            "/v1/recordings",
            headers={
                "Authorization": f"Bearer {_TOKEN}",
                "Content-Type": "audio/wav",
                "X-Recording-Duration-Ms": "340",
            },
            content=audio,
        )
        recording_id = upload.json()["recording"]["recording_id"]
        response = self.client.get(
            f"/v1/recordings/{recording_id}/audio",
            headers={"Authorization": f"Bearer {_TOKEN}"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, audio)
        self.assertEqual(response.headers["content-type"], "audio/wav")
        self.assertEqual(response.headers["cache-control"], "private, no-store")
        self.assertEqual(response.headers["x-content-type-options"], "nosniff")

    def test_recording_audio_is_not_retrievable_by_another_user(self) -> None:
        audio = _wav_audio(1000)
        upload = self.client.post(
            "/v1/recordings",
            headers={
                "Authorization": f"Bearer {_TOKEN}",
                "Content-Type": "audio/wav",
                "X-Recording-Duration-Ms": "1000",
            },
            content=audio,
        )
        recording_id = upload.json()["recording"]["recording_id"]
        self.gateway.identity = _identity()
        self.gateway.identity["user"]["id"] = "ec188b2b-d683-4c7f-a2de-c217eae6127a"
        response = self.client.get(
            f"/v1/recordings/{recording_id}/audio",
            headers={"Authorization": "Bearer other-user-token"},
        )
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json(), {"error": "recording_not_found"})
        listing = self.client.get(
            "/v1/recordings",
            headers={"Authorization": "Bearer other-user-token"},
        )
        self.assertEqual(listing.status_code, 200)
        self.assertEqual(listing.json(), {"recordings": []})
        self.assertEqual(
            [call for call in self.gateway.select_calls if call[0] == "voice_recordings"],
            [
                ("voice_recordings", "other-user-token"),
                ("voice_recordings", "other-user-token"),
            ],
        )

    def test_anonymous_cluster_lookup_does_not_invent_user_identity(self) -> None:
        self.gateway.rpc_result = {"cluster": {"id": _CLUSTER_ID}, "reports": []}
        response = self.client.get(f"/v1/clusters/{_CLUSTER_ID}")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), self.gateway.rpc_result)
        self.assertEqual(
            self.gateway.rpc_calls,
            [("rec_get_cluster", {"p_cluster_id": _CLUSTER_ID}, None)],
        )

    def test_public_cluster_discovery_is_anonymous_and_validates_filters(self) -> None:
        cluster = {
            "id": _CLUSTER_ID,
            "scope": "public",
            "category": "water",
            "label": "Jaipur · Ward 4",
            "report_count": 8,
            "unique_contributor_count": 6,
            "status": "open",
            "created_at": "2026-01-01T00:00:00+00:00",
            "updated_at": "2026-01-02T00:00:00+00:00",
        }
        self.gateway.rpc_result = {"clusters": [cluster], "total": 1}

        response = self.client.get(
            "/v1/clusters?q=Jaipur&category=water&limit=12&offset=0"
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"clusters": [cluster], "total": 1})
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(
            self.gateway.rpc_calls,
            [
                (
                    "rec_list_public_clusters",
                    {
                        "p_query": "Jaipur",
                        "p_category": "water",
                        "p_limit": 12,
                        "p_offset": 0,
                    },
                    None,
                )
            ],
        )

    def test_public_cluster_discovery_rejects_private_or_malformed_results(self) -> None:
        self.gateway.rpc_result = {
            "clusters": [
                {
                    "id": _CLUSTER_ID,
                    "scope": "personal",
                    "category": "education",
                    "label": "Personal challenge",
                    "report_count": 1,
                    "unique_contributor_count": 1,
                    "status": "open",
                    "created_at": "2026-01-01T00:00:00+00:00",
                    "updated_at": "2026-01-01T00:00:00+00:00",
                }
            ],
            "total": 1,
        }

        response = self.client.get("/v1/clusters")

        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json(), {"error": "discovery_failed"})

    def test_public_cluster_discovery_rejects_invalid_query_without_database_access(
        self,
    ) -> None:
        response = self.client.get("/v1/clusters?category=education")

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "invalid_discovery_query"})
        self.assertEqual(self.gateway.rpc_calls, [])

    def test_invalid_cluster_id_is_rejected(self) -> None:
        response = self.client.get("/v1/clusters/not-a-uuid")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "invalid_cluster_id"})
        self.assertEqual(self.gateway.rpc_calls, [])


class SupabaseGatewayTests(unittest.TestCase):
    def test_service_role_keys_are_rejected_from_public_configuration(self) -> None:
        payload = base64.urlsafe_b64encode(
            json.dumps({"role": "service_role"}).encode()
        ).decode().rstrip("=")
        service_role_jwt = f"header.{payload}.signature"
        with patch.dict(
            "os.environ",
            {
                "SUPABASE_URL": "https://example.supabase.co",
                "SUPABASE_PUBLISHABLE_KEY": service_role_jwt,
            },
            clear=True,
        ):
            self.assertIsNone(SupabaseConfig.from_environment())

    def test_requests_send_publishable_key_and_caller_jwt_only(self) -> None:
        class FakeResponse:
            def __enter__(self) -> "FakeResponse":
                return self

            def __exit__(self, *_args: object) -> None:
                return None

            def read(self) -> bytes:
                return b'{"ok":true}'

        gateway = SupabaseGateway(
            SupabaseConfig(
                url="https://example.supabase.co",
                publishable_key="sb_publishable_test",
            )
        )
        with patch("app.supabase.urlopen", return_value=FakeResponse()) as mocked:
            result = gateway.rpc("rec_submit_solution", {"p_solution": {}}, _TOKEN)

        request = mocked.call_args.args[0]
        self.assertEqual(result, {"ok": True})
        self.assertEqual(request.get_header("Apikey"), "sb_publishable_test")
        self.assertEqual(request.get_header("Authorization"), f"Bearer {_TOKEN}")
        self.assertNotIn("service_role", request.headers.values())

    def test_storage_upload_sends_original_binary_and_storage_download_is_binary(self) -> None:
        class FakeResponse:
            def __init__(self, value: bytes) -> None:
                self.value = value

            def __enter__(self) -> "FakeResponse":
                return self

            def __exit__(self, *_args: object) -> None:
                return None

            def read(self) -> bytes:
                return self.value

        audio = b"\x00unmodified-audio\xff"
        gateway = SupabaseGateway(
            SupabaseConfig(
                url="https://example.supabase.co",
                publishable_key="sb_publishable_test",
            )
        )
        with patch(
            "app.supabase.urlopen",
            side_effect=[
                FakeResponse(b'{"Key":"voice-recordings/path.webm"}'),
                FakeResponse(audio),
            ],
        ) as mocked:
            uploaded = gateway.upload_storage_object(
                "voice-recordings", f"{_USER_ID}/recording.webm", _TOKEN,
                "audio/webm", audio
            )
            downloaded = gateway.download_storage_object(
                "voice-recordings", f"{_USER_ID}/recording.webm", _TOKEN
            )

        upload_request = mocked.call_args_list[0].args[0]
        download_request = mocked.call_args_list[1].args[0]
        self.assertEqual(uploaded, {"Key": "voice-recordings/path.webm"})
        self.assertEqual(upload_request.data, audio)
        self.assertEqual(upload_request.get_header("Content-type"), "audio/webm")
        self.assertEqual(upload_request.get_header("Authorization"), f"Bearer {_TOKEN}")
        self.assertEqual(downloaded, audio)
        self.assertEqual(download_request.get_header("Accept"), "*/*")
        self.assertEqual(download_request.get_header("Authorization"), f"Bearer {_TOKEN}")
        self.assertEqual(mocked.call_args_list[0].kwargs["timeout"], 120)
        self.assertEqual(mocked.call_args_list[1].kwargs["timeout"], 120)


if __name__ == "__main__":
    unittest.main()

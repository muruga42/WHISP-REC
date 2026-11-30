import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.errors import SupabaseHTTPError
from app.main import app

_USER_ID = "6a1e5b64-79ed-4db4-b4ac-449a1a745103"
_REPORT_ID = "4ac28662-c706-4468-a6f1-684b9f4e3e12"
_SOLUTION_ID = "5a1d5b64-79ed-4db4-b4ac-449a1a745103"
_ATTACHMENT_ID = "8a1d5b64-79ed-4db4-b4ac-449a1a745103"
_TOKEN = "test-user-jwt"


class FakeGateway:
    def __init__(self) -> None:
        self.rpc_calls: list[tuple[str, dict, str | None]] = []
        self.storage_uploads: list[tuple[str, str, str, str, bytes]] = []
        self.storage_deletes: list[tuple[str, str, str]] = []
        self.report_solutions: dict = {"solutions": []}
        self.fail_attachment_registration = False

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
        if name == "consume_my_engine03_rate_limit":
            return [{"allowed": True, "retry_after_seconds": 0}]
        if name == "rec_list_report_solutions":
            return self.report_solutions
        if name == "rec_submit_report_solution":
            return {
                "solution_id": _SOLUTION_ID,
                "report_id": _REPORT_ID,
                "status": "proposed",
                "stage": "proposed",
            }
        if name == "rec_update_report_solution":
            return {"solution_id": _SOLUTION_ID, "status": params["p_status"]}
        if name == "rec_update_report_status":
            return {"report_id": _REPORT_ID, "status": params["p_status"]}
        if name == "rec_register_solution_attachment":
            if self.fail_attachment_registration:
                raise SupabaseHTTPError(500, {"code": "qa_registration_failure"})
            return {
                "id": params["p_attachment_id"],
                "solution_id": params["p_solution_id"],
                "file_name": params["p_file_name"],
                "content_type": params["p_content_type"],
                "file_size_bytes": params["p_file_size_bytes"],
                "created_at": "2026-01-01T00:00:00+00:00",
            }
        if name == "rec_list_solution_attachments":
            return {"attachments": []}
        if name == "rec_get_solution_attachment":
            return {
                "id": _ATTACHMENT_ID,
                "solution_id": _SOLUTION_ID,
                "storage_path": f"{_SOLUTION_ID}/{_USER_ID}/{_ATTACHMENT_ID}.pdf",
                "file_name": "evidence.pdf",
                "content_type": "application/pdf",
                "file_size_bytes": 9,
            }
        raise AssertionError(f"Unexpected RPC: {name}")

    def upload_storage_object(
        self,
        bucket: str,
        path: str,
        token: str,
        content_type: str,
        content: bytes,
    ) -> dict:
        self.storage_uploads.append((bucket, path, token, content_type, content))
        return {"Key": path}

    def download_storage_object(self, _bucket: str, _path: str, _token: str) -> bytes:
        return b"%PDF-1.7\n"

    def delete_storage_object(self, bucket: str, path: str, token: str) -> dict:
        self.storage_deletes.append((bucket, path, token))
        return {}

    def public_profile_picture_url(self, _picture_path: str, _user_id: str) -> str:
        return "https://qa.example.test/profile-picture"


class ReportSolutionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.gateway = FakeGateway()
        self.gateway_patch = patch(
            "app.api.create_gateway", return_value=self.gateway
        )
        self.gateway_patch.start()
        self.addCleanup(self.gateway_patch.stop)
        self.auth_headers = {"Authorization": f"Bearer {_TOKEN}"}

    def test_report_solutions_are_listed_without_anonymous_identity(self) -> None:
        response = self.client.get(f"/v1/reports/{_REPORT_ID}/solutions")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"solutions": []})
        self.assertEqual(
            self.gateway.rpc_calls[-1],
            (
                "rec_list_report_solutions",
                {"p_report_id": _REPORT_ID},
                None,
            ),
        )

    def test_report_solution_submission_is_authenticated_and_report_linked(
        self,
    ) -> None:
        response = self.client.post(
            f"/v1/reports/{_REPORT_ID}/solutions",
            headers=self.auth_headers,
            json={
                "expertise": "Water systems",
                "approach": "Repair the leaking pipe and test the joint.",
                "resources": "Replacement pipe and a technician",
                "timeline": "Two days",
                "impact": "Restore a reliable water supply.",
            },
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["report_id"], _REPORT_ID)
        self.assertEqual(
            self.gateway.rpc_calls[-1][0], "rec_submit_report_solution"
        )
        self.assertEqual(self.gateway.rpc_calls[-1][2], _TOKEN)

    def test_messaging_and_feedback_routes_are_removed(self) -> None:
        for feature in ("messages", "feedback"):
            path = f"/v1/solutions/{_SOLUTION_ID}/{feature}"
            self.assertEqual(self.client.get(path).status_code, 404)
            self.assertEqual(
                self.client.post(path, headers=self.auth_headers, json={}).status_code,
                404,
            )
        self.assertEqual(self.gateway.rpc_calls, [])

    def test_solution_attachment_upload_registers_private_metadata(self) -> None:
        response = self.client.post(
            f"/v1/solutions/{_SOLUTION_ID}/attachments",
            headers={
                **self.auth_headers,
                "Content-Type": "application/pdf",
                "X-File-Name": "evidence%20report.pdf",
            },
            content=b"%PDF-1.7\n",
        )

        self.assertEqual(response.status_code, 201)
        attachment = response.json()["attachment"]
        self.assertEqual(attachment["file_name"], "evidence report.pdf")
        self.assertEqual(attachment["file_size_bytes"], 9)
        self.assertEqual(self.gateway.storage_uploads[0][0], "solution-attachments")
        self.assertIn(f"{_SOLUTION_ID}/{_USER_ID}/", self.gateway.storage_uploads[0][1])
        self.assertEqual(
            self.gateway.rpc_calls[-1][0], "rec_register_solution_attachment"
        )

    def test_solution_attachment_rejects_mime_mismatch(self) -> None:
        response = self.client.post(
            f"/v1/solutions/{_SOLUTION_ID}/attachments",
            headers={
                **self.auth_headers,
                "Content-Type": "application/pdf",
                "X-File-Name": "evidence.pdf",
            },
            content=b"not a PDF",
        )

        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.gateway.storage_uploads, [])
        self.assertFalse(
            any(name == "rec_register_solution_attachment" for name, _, _ in self.gateway.rpc_calls)
        )

    def test_solution_attachment_rejects_oversized_file_before_storage(self) -> None:
        response = self.client.post(
            f"/v1/solutions/{_SOLUTION_ID}/attachments",
            headers={
                **self.auth_headers,
                "Content-Type": "text/plain",
                "X-File-Name": "oversized.txt",
            },
            content=b"x" * (10 * 1024 * 1024 + 1),
        )

        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.json(), {"error": "solution_attachment_too_large"})
        self.assertEqual(self.gateway.storage_uploads, [])
        self.assertEqual(self.gateway.storage_deletes, [])

    def test_failed_attachment_metadata_registration_deletes_uploaded_bytes(
        self,
    ) -> None:
        self.gateway.fail_attachment_registration = True
        response = self.client.post(
            f"/v1/solutions/{_SOLUTION_ID}/attachments",
            headers={
                **self.auth_headers,
                "Content-Type": "application/pdf",
                "X-File-Name": "evidence.pdf",
            },
            content=b"%PDF-1.7\n",
        )

        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json(), {"error": "solution_attachment_save_failed"})
        self.assertEqual(len(self.gateway.storage_uploads), 1)
        uploaded = self.gateway.storage_uploads[0]
        self.assertEqual(
            self.gateway.storage_deletes,
            [(uploaded[0], uploaded[1], _TOKEN)],
        )

    def test_solution_attachment_download_is_private_and_nosniff(self) -> None:
        response = self.client.get(
            f"/v1/solutions/attachments/{_ATTACHMENT_ID}",
            headers=self.auth_headers,
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, b"%PDF-1.7\n")
        self.assertEqual(response.headers["content-type"], "application/pdf")
        self.assertEqual(response.headers["x-content-type-options"], "nosniff")
        self.assertEqual(
            response.headers["content-disposition"],
            "attachment; filename*=UTF-8''evidence.pdf",
        )

    def test_solution_attachment_listing_requires_authentication(self) -> None:
        unauthenticated = self.client.get(
            f"/v1/solutions/{_SOLUTION_ID}/attachments"
        )
        authenticated = self.client.get(
            f"/v1/solutions/{_SOLUTION_ID}/attachments",
            headers=self.auth_headers,
        )

        self.assertEqual(unauthenticated.status_code, 401)
        self.assertEqual(authenticated.status_code, 200)
        self.assertEqual(authenticated.json(), {"attachments": []})

    def test_public_contributor_profile_is_sanitized_for_display(self) -> None:
        self.gateway.report_solutions = {
            "solutions": [
                {
                    "solution_id": _SOLUTION_ID,
                    "contributor_profile": {
                        "user_id": _USER_ID,
                        "display_name": "QA Contributor",
                        "bio": "Public bio",
                        "profile_picture_path": f"{_USER_ID}/avatar.png",
                    },
                }
            ]
        }

        response = self.client.get(f"/v1/reports/{_REPORT_ID}/solutions")

        self.assertEqual(response.status_code, 200)
        profile = response.json()["solutions"][0]["contributor_profile"]
        self.assertEqual(profile["display_name"], "QA Contributor")
        self.assertEqual(profile["bio"], "Public bio")
        self.assertEqual(
            profile["profile_picture"],
            "https://qa.example.test/profile-picture",
        )
        self.assertNotIn("user_id", profile)
        self.assertNotIn("profile_picture_path", profile)


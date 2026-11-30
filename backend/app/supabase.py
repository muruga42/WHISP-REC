import base64
import json
import os
import re
from dataclasses import dataclass
from http.client import HTTPException as HTTPClientError
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlparse
from urllib.request import Request, urlopen
from uuid import UUID

from app.errors import (
    SupabaseDataError,
    SupabaseHTTPError,
    SupabaseNotConfigured,
    SupabaseUnavailable,
)

_PICTURE_FILE_PATTERN = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)",
    re.IGNORECASE,
)
_TIMEOUT_SECONDS = 10
_AUDIO_TRANSFER_TIMEOUT_SECONDS = 120


def _is_public_key(key: str) -> bool:
    if key.startswith("sb_secret_"):
        return False
    parts = key.split(".")
    if len(parts) == 3:
        try:
            payload = parts[1] + "=" * (-len(parts[1]) % 4)
            claims = json.loads(base64.urlsafe_b64decode(payload))
        except (ValueError, json.JSONDecodeError):
            return True
        if isinstance(claims, dict) and claims.get("role") == "service_role":
            return False
    return True


@dataclass(frozen=True)
class SupabaseConfig:
    url: str
    publishable_key: str

    @classmethod
    def from_environment(cls) -> "SupabaseConfig | None":
        url = (
            os.getenv("SUPABASE_URL")
            or os.getenv("NEXT_PUBLIC_SUPABASE_URL")
            or ""
        ).strip()
        key = (
            os.getenv("SUPABASE_PUBLISHABLE_KEY")
            or os.getenv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY")
            or os.getenv("NEXT_PUBLIC_SUPABASE_ANON_KEY")
            or ""
        ).strip()
        try:
            parsed = urlparse(url)
            parsed.port
        except ValueError:
            return None
        if (
            not url
            or parsed.scheme not in {"http", "https"}
            or not parsed.netloc
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
            or not key
            or not _is_public_key(key)
        ):
            return None
        return cls(url=url.rstrip("/"), publishable_key=key)


class SupabaseGateway:
    def __init__(self, config: SupabaseConfig) -> None:
        self._config = config

    def _request(
        self,
        path: str,
        *,
        method: str = "GET",
        token: str | None = None,
        body: dict[str, Any] | None = None,
        raw_body: bytes | None = None,
        content_type: str | None = None,
        query: dict[str, str] | None = None,
        raw_response: bool = False,
        timeout_seconds: int = _TIMEOUT_SECONDS,
    ) -> Any:
        url = f"{self._config.url}/{path.lstrip('/')}"
        if query:
            url = f"{url}?{urlencode(query, safe='(),.*')}"

        headers = {
            "apikey": self._config.publishable_key,
            "Accept": "*/*" if raw_response else "application/json",
        }
        if token:
            headers["Authorization"] = f"Bearer {token}"
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body, separators=(",", ":")).encode("utf-8")
        if raw_body is not None:
            headers["Content-Type"] = content_type or "application/octet-stream"
            data = raw_body

        request = Request(url, data=data, headers=headers, method=method)
        try:
            with urlopen(request, timeout=timeout_seconds) as response:
                raw = response.read()
                if raw_response:
                    return raw
                return json.loads(raw) if raw else None
        except HTTPError as error:
            raw = error.read()
            try:
                payload = json.loads(raw) if raw else {}
            except (ValueError, json.JSONDecodeError):
                payload = {}
            raise SupabaseHTTPError(error.code, payload) from None
        except (URLError, TimeoutError, OSError, HTTPClientError) as error:
            raise SupabaseUnavailable("Supabase request failed.") from error
        except (ValueError, json.JSONDecodeError) as error:
            raise SupabaseUnavailable("Supabase returned invalid JSON.") from error

    def get_auth_user(self, token: str) -> dict[str, Any] | None:
        try:
            result = self._request("auth/v1/user", token=token)
        except SupabaseHTTPError as error:
            if error.status_code in {401, 403}:
                return None
            raise
        if not isinstance(result, dict):
            raise SupabaseDataError("Supabase Auth returned an invalid user.")
        return result

    def select(
        self, table: str, token: str, query: dict[str, str]
    ) -> list[dict[str, Any]]:
        result = self._request(f"rest/v1/{table}", token=token, query=query)
        if not isinstance(result, list) or not all(
            isinstance(row, dict) for row in result
        ):
            raise SupabaseDataError("Supabase returned an invalid row set.")
        return result

    def rpc(
        self,
        name: str,
        params: dict[str, Any],
        token: str | None = None,
    ) -> Any:
        return self._request(
            f"rest/v1/rpc/{name}",
            method="POST",
            token=token,
            body=params,
        )

    def upload_storage_object(
        self, bucket: str, path: str, token: str, content_type: str, audio: bytes
    ) -> Any:
        object_path = quote(path, safe="/")
        return self._request(
            f"storage/v1/object/{quote(bucket, safe='')}/{object_path}",
            method="POST",
            token=token,
            raw_body=audio,
            content_type=content_type,
            timeout_seconds=_AUDIO_TRANSFER_TIMEOUT_SECONDS,
        )

    def download_storage_object(
        self, bucket: str, path: str, token: str
    ) -> bytes:
        object_path = quote(path, safe="/")
        result = self._request(
            f"storage/v1/object/{quote(bucket, safe='')}/{object_path}",
            token=token,
            raw_response=True,
            timeout_seconds=_AUDIO_TRANSFER_TIMEOUT_SECONDS,
        )
        if not isinstance(result, bytes):
            raise SupabaseDataError("Supabase Storage returned invalid audio.")
        return result

    def delete_storage_object(self, bucket: str, path: str, token: str) -> Any:
        return self._request(
            f"storage/v1/object/{quote(bucket, safe='')}",
            method="DELETE",
            token=token,
            body={"prefixes": [path]},
        )

    def get_identity(self, token: str) -> dict[str, Any] | None:
        auth_user = self.get_auth_user(token)
        if auth_user is None:
            return None
        user_id = auth_user.get("id")
        if not isinstance(user_id, str):
            raise SupabaseDataError("Supabase Auth returned an invalid user ID.")
        try:
            UUID(user_id)
        except ValueError as error:
            raise SupabaseDataError("Supabase Auth returned an invalid user ID.") from error

        users = self.select(
            "users",
            token,
            {
                "select": "id,email,full_name,account_status,terms_accepted_at,created_at",
                "id": f"eq.{user_id}",
                "limit": "1",
            },
        )
        profiles = self.select(
            "user_profiles",
            token,
            {
                "select": "profile_picture,preferred_language,bio,reporting_privacy",
                "user_id": f"eq.{user_id}",
                "limit": "1",
            },
        )
        role_rows = self.select(
            "user_roles",
            token,
            {"select": "role", "user_id": f"eq.{user_id}"},
        )
        capability_rows = self.select(
            "user_capabilities",
            token,
            {"select": "capability", "user_id": f"eq.{user_id}"},
        )
        if len(users) != 1 or len(profiles) != 1:
            raise SupabaseDataError(
                "The authenticated account is missing its application profile."
            )

        user = users[0]
        profile = profiles[0]
        picture_path = self._owned_picture_path(
            profile.get("profile_picture"), user_id
        )
        roles = [row["role"] for row in role_rows if isinstance(row.get("role"), str)]
        capabilities = [
            row["capability"]
            for row in capability_rows
            if isinstance(row.get("capability"), str)
        ]

        for field in ("email", "full_name", "account_status", "created_at"):
            if not isinstance(user.get(field), str):
                raise SupabaseDataError("Supabase returned an invalid user record.")
        if not isinstance(profile.get("preferred_language"), str) or not isinstance(
            profile.get("reporting_privacy"), str
        ):
            raise SupabaseDataError("Supabase returned an invalid profile.")
        if profile.get("bio") is not None and not isinstance(profile.get("bio"), str):
            raise SupabaseDataError("Supabase returned an invalid profile.")
        terms_accepted_at = user.get("terms_accepted_at")
        if terms_accepted_at is not None and not isinstance(terms_accepted_at, str):
            raise SupabaseDataError("Supabase returned an invalid user record.")

        return {
            "user": {
                "id": user_id,
                "email": user["email"],
                "fullName": user["full_name"],
                "accountStatus": user["account_status"],
                "termsAcceptedAt": terms_accepted_at,
                "createdAt": user["created_at"],
            },
            "profile": {
                "profilePicture": (
                    self._public_picture_url(picture_path)
                    if picture_path is not None
                    else None
                ),
                "profilePicturePath": picture_path,
                "preferredLanguage": profile["preferred_language"],
                "bio": profile.get("bio"),
                "reportingPrivacy": profile["reporting_privacy"],
            },
            "roles": roles,
            "isAdministrator": "Administrator" in roles,
            "capabilities": capabilities,
        }

    def _owned_picture_path(self, value: Any, user_id: str) -> str | None:
        if value is None:
            return None
        if not isinstance(value, str):
            raise SupabaseDataError("Stored profile picture path is invalid.")

        path = value
        if path.startswith(("http://", "https://")):
            try:
                stored = urlparse(path)
                project = urlparse(self._config.url)
            except ValueError as error:
                raise SupabaseDataError(
                    "Stored profile picture URL is invalid."
                ) from error
            prefix = f"/storage/v1/object/public/profile-pictures/{user_id}/"
            if (
                (stored.scheme, stored.netloc) != (project.scheme, project.netloc)
                or not stored.path.startswith(prefix)
            ):
                raise SupabaseDataError(
                    "Stored profile picture is not owned by this user."
                )
            path = stored.path[len(prefix) :]
        elif path.startswith(f"{user_id}/"):
            path = path[len(user_id) + 1 :]
        else:
            raise SupabaseDataError("Stored profile picture path is invalid.")

        if _PICTURE_FILE_PATTERN.fullmatch(path) is None:
            raise SupabaseDataError("Stored profile picture path is invalid.")
        return f"{user_id}/{path}"

    def _public_picture_url(self, path: str) -> str:
        encoded_path = quote(path, safe="/")
        return (
            f"{self._config.url}/storage/v1/object/public/"
            f"profile-pictures/{encoded_path}"
        )

    def public_profile_picture_url(
        self, value: Any, user_id: str
    ) -> str | None:
        if value is None:
            return None
        try:
            UUID(user_id)
        except ValueError as error:
            raise SupabaseDataError("Stored profile picture owner is invalid.") from error
        path = self._owned_picture_path(value, user_id)
        return self._public_picture_url(path) if path is not None else None


def create_gateway() -> SupabaseGateway:
    config = SupabaseConfig.from_environment()
    if config is None:
        raise SupabaseNotConfigured("Supabase URL and publishable key are required.")
    return SupabaseGateway(config)

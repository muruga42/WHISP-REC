from __future__ import annotations

import logging
import re
from typing import Any
from urllib.parse import quote, unquote_to_bytes
from uuid import uuid4

from fastapi import APIRouter, Request
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse, Response

from app.api import (
    _get_bearer_token,
    _get_gateway_for_route,
    _read_limited_request_body,
    _read_object,
    _recording_user_id,
)
from app.errors import APIError, SupabaseDataError, SupabaseError, SupabaseHTTPError
from app.rate_limit import enforce_engine03_rate_limit
from app.supabase import SupabaseGateway

logger = logging.getLogger(__name__)
router = APIRouter()

_UUID_PATTERN = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
    re.IGNORECASE,
)
_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024
_ATTACHMENT_MEDIA_TYPES = {
    "application/pdf": ("pdf", b"%PDF-"),
    "image/jpeg": ("jpg", b"\xff\xd8\xff"),
    "image/png": ("png", b"\x89PNG\r\n\x1a\n"),
    "image/webp": ("webp", None),
    "text/plain": ("txt", None),
}


def _bounded_string(value: object, minimum: int, maximum: int) -> bool:
    return (
        isinstance(value, str)
        and minimum <= len(value.strip()) <= maximum
    )


def _attachment_name(request: Request, extension: str) -> str:
    encoded_name = request.headers.get("x-file-name", "")
    try:
        name = unquote_to_bytes(encoded_name).decode("utf-8") if encoded_name else ""
    except UnicodeDecodeError:
        raise APIError(400, "invalid_solution_attachment") from None
    if not name:
        name = f"attachment.{extension}"
    if (
        len(name) > 180
        or name in {".", ".."}
        or "/" in name
        or "\\" in name
        or any(ord(character) < 32 or ord(character) == 127 for character in name)
    ):
        raise APIError(400, "invalid_solution_attachment")
    return name


def _valid_attachment_bytes(content_type: str, content: bytes) -> bool:
    signature = _ATTACHMENT_MEDIA_TYPES[content_type][1]
    if signature is not None:
        return content.startswith(signature)
    if content_type == "image/webp":
        return (
            len(content) >= 12
            and content[:4] == b"RIFF"
            and content[8:12] == b"WEBP"
        )
    try:
        content.decode("utf-8")
    except UnicodeDecodeError:
        return False
    return b"\x00" not in content


async def _rpc(
    gateway: SupabaseGateway,
    name: str,
    params: dict[str, Any],
    token: str | None,
    error_code: str,
) -> Any:
    try:
        return await run_in_threadpool(gateway.rpc, name, params, token)
    except SupabaseHTTPError as error:
        if error.code == "42501":
            raise APIError(403, "not_authorized") from None
        logger.exception("%s failed.", error_code)
        raise APIError(502, error_code) from None
    except SupabaseError:
        logger.exception("%s failed.", error_code)
        raise APIError(502, error_code) from None


@router.get("/reports/{report_id}/solutions")
async def list_report_solutions(report_id: str, request: Request) -> JSONResponse:
    if _UUID_PATTERN.fullmatch(report_id) is None:
        raise APIError(400, "invalid_report_id")
    gateway = _get_gateway_for_route("solution_lookup_unavailable", 503)
    result = await _rpc(
        gateway,
        "rec_list_report_solutions",
        {"p_report_id": report_id},
        _get_bearer_token(request),
        "solution_lookup_failed",
    )
    if (
        not isinstance(result, dict)
        or not isinstance(result.get("solutions"), list)
        or any(not isinstance(solution, dict) for solution in result["solutions"])
    ):
        logger.error("Report solution lookup returned invalid data.")
        raise APIError(502, "solution_lookup_failed")
    for solution in result["solutions"]:
        profile = solution.get("contributor_profile")
        if profile is None:
            solution["contributor_profile"] = {
                "display_name": None,
                "bio": None,
                "profile_picture": None,
            }
            continue
        if (
            not isinstance(profile, dict)
            or not (
                profile.get("display_name") is None
                or isinstance(profile.get("display_name"), str)
            )
            or not (profile.get("bio") is None or isinstance(profile.get("bio"), str))
            or not (
                profile.get("profile_picture_path") is None
                or isinstance(profile.get("profile_picture_path"), str)
            )
            or not (profile.get("user_id") is None or isinstance(profile.get("user_id"), str))
        ):
            logger.error("Contributor profile returned invalid data.")
            raise APIError(502, "solution_lookup_failed")
        picture_path = profile.get("profile_picture_path")
        picture_url = None
        if picture_path is not None:
            user_id = profile.get("user_id")
            if not isinstance(user_id, str):
                logger.error("Public contributor picture has no owner ID.")
                raise APIError(502, "solution_lookup_failed")
            try:
                picture_url = gateway.public_profile_picture_url(
                    picture_path, user_id
                )
            except SupabaseDataError:
                logger.exception("Contributor profile picture path is invalid.")
                raise APIError(502, "solution_lookup_failed") from None
        solution["contributor_profile"] = {
            "display_name": profile.get("display_name"),
            "bio": profile.get("bio"),
            "profile_picture": picture_url,
        }
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@router.post("/reports/{report_id}/solutions")
async def submit_report_solution(report_id: str, request: Request) -> JSONResponse:
    if _UUID_PATTERN.fullmatch(report_id) is None:
        raise APIError(400, "invalid_report_id")
    value = await _read_object(request, "invalid_solution")
    expected = {
        "expertise",
        "approach",
        "resources",
        "timeline",
        "impact",
        "organization_id",
    }
    organization_id = value.get("organization_id")
    if "organization_id" not in value:
        organization_id = None
    if (
        set(value) - expected
        or not {"expertise", "approach", "resources", "timeline", "impact"} <= set(value)
        or not _bounded_string(value.get("expertise"), 2, 300)
        or not _bounded_string(value.get("approach"), 5, 2000)
        or not _bounded_string(value.get("resources"), 2, 1000)
        or not _bounded_string(value.get("timeline"), 2, 200)
        or not _bounded_string(value.get("impact"), 5, 1000)
        or (
            organization_id is not None
            and (
                not isinstance(organization_id, str)
                or not _UUID_PATTERN.fullmatch(organization_id)
            )
        )
    ):
        raise APIError(400, "invalid_solution")
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("solution_submission_unavailable", 503)
    await _recording_user_id(gateway, token)
    result = await _rpc(
        gateway,
        "rec_submit_report_solution",
        {
            "p_report_id": report_id,
            "p_solution": {
                key: value[key].strip()
                for key in (
                    "expertise",
                    "approach",
                    "resources",
                    "timeline",
                    "impact",
                )
                if key in value
            } | (
                {"organization_id": organization_id}
                if organization_id is not None
                else {}
            ),
        },
        token,
        "solution_submission_failed",
    )
    if not isinstance(result, dict) or result.get("status") != "proposed":
        logger.error("Report solution submission returned invalid data.")
        raise APIError(502, "solution_submission_failed")
    return JSONResponse(result, status_code=201)


@router.patch("/solutions/{solution_id}/status")
async def update_report_solution(solution_id: str, request: Request) -> JSONResponse:
    if _UUID_PATTERN.fullmatch(solution_id) is None:
        raise APIError(400, "invalid_solution_id")
    value = await _read_object(request, "invalid_solution_status")
    status = value.get("status")
    if set(value) != {"status"} or status not in {
        "under_review",
        "verified",
        "approved",
        "accepted",
        "rejected",
        "needs_revision",
        "withdrawn",
        "in_progress",
        "implementation_submitted",
        "completed",
    }:
        raise APIError(400, "invalid_solution_status")
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("solution_update_unavailable", 503)
    await _recording_user_id(gateway, token)
    result = await _rpc(
        gateway,
        "rec_update_report_solution",
        {"p_solution_id": solution_id, "p_status": status},
        token,
        "solution_update_failed",
    )
    return JSONResponse(result)


@router.patch("/reports/{report_id}/status")
async def update_report_status(report_id: str, request: Request) -> JSONResponse:
    if _UUID_PATTERN.fullmatch(report_id) is None:
        raise APIError(400, "invalid_report_id")
    value = await _read_object(request, "invalid_report_status")
    status = value.get("status")
    if set(value) != {"status"} or status not in {
        "in_progress",
        "resolved",
        "closed",
    }:
        raise APIError(400, "invalid_report_status")
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("report_update_unavailable", 503)
    await _recording_user_id(gateway, token)
    result = await _rpc(
        gateway,
        "rec_update_report_status",
        {"p_report_id": report_id, "p_status": status},
        token,
        "report_update_failed",
    )
    return JSONResponse(result)


@router.get("/solutions/{solution_id}/attachments")
async def list_solution_attachments(
    solution_id: str, request: Request
) -> JSONResponse:
    if _UUID_PATTERN.fullmatch(solution_id) is None:
        raise APIError(400, "invalid_solution_id")
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("solution_attachment_unavailable", 503)
    await _recording_user_id(gateway, token)
    result = await _rpc(
        gateway,
        "rec_list_solution_attachments",
        {"p_solution_id": solution_id},
        token,
        "solution_attachment_lookup_failed",
    )
    if (
        not isinstance(result, dict)
        or not isinstance(result.get("attachments"), list)
        or any(not isinstance(item, dict) for item in result["attachments"])
    ):
        logger.error("Solution attachment lookup returned invalid data.")
        raise APIError(502, "solution_attachment_lookup_failed")
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@router.post("/solutions/{solution_id}/attachments")
async def upload_solution_attachment(
    solution_id: str, request: Request
) -> JSONResponse:
    if _UUID_PATTERN.fullmatch(solution_id) is None:
        raise APIError(400, "invalid_solution_id")
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("solution_attachment_unavailable", 503)
    user_id = await _recording_user_id(gateway, token)
    await run_in_threadpool(
        enforce_engine03_rate_limit, gateway, token, "recording_upload"
    )

    content_length = request.headers.get("content-length")
    if content_length is not None and re.fullmatch(r"[0-9]+", content_length) is None:
        raise APIError(400, "invalid_solution_attachment")
    if content_length is not None and int(content_length) > _ATTACHMENT_MAX_BYTES:
        raise APIError(413, "solution_attachment_too_large")
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    media_type = _ATTACHMENT_MEDIA_TYPES.get(content_type)
    if media_type is None:
        raise APIError(415, "unsupported_solution_attachment")
    file_name = _attachment_name(request, media_type[0])
    content = await _read_limited_request_body(
        request, _ATTACHMENT_MAX_BYTES, "solution_attachment_too_large"
    )
    if not content or not _valid_attachment_bytes(content_type, content):
        raise APIError(422, "invalid_solution_attachment")

    attachment_id = str(uuid4())
    storage_path = (
        f"{solution_id}/{user_id}/{attachment_id}.{media_type[0]}"
    )
    try:
        uploaded = await run_in_threadpool(
            gateway.upload_storage_object,
            "solution-attachments",
            storage_path,
            token,
            content_type,
            content,
        )
        if not isinstance(uploaded, dict):
            raise SupabaseDataError("Supabase Storage returned an invalid upload.")
    except SupabaseHTTPError as error:
        if error.status_code in {401, 403}:
            raise APIError(403, "not_authorized") from None
        logger.exception("Solution attachment upload failed.")
        raise APIError(502, "solution_attachment_upload_failed") from None
    except SupabaseError:
        logger.exception("Solution attachment upload failed.")
        raise APIError(502, "solution_attachment_upload_failed") from None

    try:
        registered = await run_in_threadpool(
            gateway.rpc,
            "rec_register_solution_attachment",
            {
                "p_attachment_id": attachment_id,
                "p_solution_id": solution_id,
                "p_storage_path": storage_path,
                "p_file_name": file_name,
                "p_content_type": content_type,
                "p_file_size_bytes": len(content),
            },
            token,
        )
    except SupabaseError as error:
        await _delete_uploaded_attachment(gateway, storage_path, token)
        if isinstance(error, SupabaseHTTPError) and error.status_code in {401, 403}:
            raise APIError(403, "not_authorized") from None
        logger.exception("Solution attachment metadata save failed.")
        raise APIError(502, "solution_attachment_save_failed") from None
    if (
        not isinstance(registered, dict)
        or registered.get("id") != attachment_id
        or registered.get("solution_id") != solution_id
        or registered.get("file_name") != file_name
        or registered.get("content_type") != content_type
        or not isinstance(registered.get("file_size_bytes"), int)
        or isinstance(registered.get("file_size_bytes"), bool)
        or registered.get("file_size_bytes") != len(content)
        or not isinstance(registered.get("created_at"), str)
        or not registered["created_at"]
    ):
        await _delete_uploaded_attachment(gateway, storage_path, token)
        logger.error("Solution attachment registration returned invalid metadata.")
        raise APIError(502, "solution_attachment_save_failed")
    return JSONResponse(
        {"attachment": registered},
        status_code=201,
        headers={"Cache-Control": "no-store"},
    )


@router.get("/solutions/attachments/{attachment_id}")
async def get_solution_attachment(
    attachment_id: str, request: Request
) -> Response:
    if _UUID_PATTERN.fullmatch(attachment_id) is None:
        raise APIError(400, "invalid_solution_attachment_id")
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("solution_attachment_unavailable", 503)
    await _recording_user_id(gateway, token)
    metadata = await _rpc(
        gateway,
        "rec_get_solution_attachment",
        {"p_attachment_id": attachment_id},
        token,
        "solution_attachment_lookup_failed",
    )
    if not isinstance(metadata, dict):
        logger.error("Solution attachment metadata returned invalid data.")
        raise APIError(502, "solution_attachment_lookup_failed")
    content_type = metadata.get("content_type")
    storage_path = metadata.get("storage_path")
    solution_id = metadata.get("solution_id")
    expected_extension = (
        _ATTACHMENT_MEDIA_TYPES[content_type][0]
        if isinstance(content_type, str) and content_type in _ATTACHMENT_MEDIA_TYPES
        else None
    )
    path_parts = storage_path.split("/") if isinstance(storage_path, str) else []
    if (
        metadata.get("id") != attachment_id
        or expected_extension is None
        or not isinstance(solution_id, str)
        or _UUID_PATTERN.fullmatch(solution_id) is None
        or len(path_parts) != 3
        or path_parts[0] != solution_id
        or _UUID_PATTERN.fullmatch(path_parts[1]) is None
        or path_parts[2] != f"{attachment_id}.{expected_extension}"
        or not isinstance(metadata.get("file_name"), str)
        or not isinstance(metadata.get("file_size_bytes"), int)
        or isinstance(metadata.get("file_size_bytes"), bool)
        or not 1 <= metadata["file_size_bytes"] <= _ATTACHMENT_MAX_BYTES
    ):
        logger.error("Solution attachment metadata returned invalid data.")
        raise APIError(502, "solution_attachment_lookup_failed")
    try:
        content = await run_in_threadpool(
            gateway.download_storage_object,
            "solution-attachments",
            metadata["storage_path"],
            token,
        )
    except SupabaseHTTPError as error:
        if error.status_code == 404:
            raise APIError(404, "solution_attachment_not_found") from None
        if error.status_code in {401, 403}:
            raise APIError(403, "not_authorized") from None
        logger.exception("Solution attachment download failed.")
        raise APIError(502, "solution_attachment_download_failed") from None
    except SupabaseError:
        logger.exception("Solution attachment download failed.")
        raise APIError(502, "solution_attachment_download_failed") from None
    if len(content) != metadata["file_size_bytes"]:
        logger.error("Solution attachment content did not match its stored size.")
        raise APIError(502, "solution_attachment_download_failed")
    return Response(
        content=content,
        media_type=metadata["content_type"],
        headers={
            "Cache-Control": "private, no-store",
            "Content-Disposition": (
                f"attachment; filename*=UTF-8''{quote(metadata['file_name'], safe='')}"
            ),
            "X-Content-Type-Options": "nosniff",
        },
    )


async def _delete_uploaded_attachment(
    gateway: SupabaseGateway, storage_path: str, token: str
) -> None:
    try:
        await run_in_threadpool(
            gateway.delete_storage_object,
            "solution-attachments",
            storage_path,
            token,
        )
    except SupabaseError:
        logger.exception("Orphaned solution attachment cleanup failed.")

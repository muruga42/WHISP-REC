from __future__ import annotations

import json
import logging
import math
import os
import re
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from fastapi import APIRouter, Request as FastAPIRequest
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from app.api import _get_bearer_token, _get_gateway_for_route, _recording_user_id
from app.errors import APIError, SupabaseError, SupabaseHTTPError
from app.languages import SARVAM_LANGUAGE_CODES
from app.rate_limit import enforce_engine03_rate_limit
from app.supabase import SupabaseGateway

logger = logging.getLogger(__name__)
router = APIRouter()

_ENDPOINT = "https://api.sarvam.ai/translate"
_MAX_REQUEST_BYTES = 16_384
_MAX_INPUT_CHARS = 6000
_MAX_CHUNK_CHARS = 2000
_MAX_OUTPUT_CHARS = 20_000
_UUID_PATTERN = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
    re.IGNORECASE,
)


def _request_timeout() -> float:
    raw = os.getenv("SARVAM_API_TIMEOUT_SECONDS", "45").strip()
    try:
        timeout = float(raw)
    except ValueError as error:
        raise APIError(503, "sarvam_configuration_invalid") from error
    if not math.isfinite(timeout) or not 1 <= timeout <= 120:
        raise APIError(503, "sarvam_configuration_invalid")
    return timeout


def _split_text(text: str) -> list[str]:
    chunks: list[str] = []
    remaining = text
    while len(remaining) > _MAX_CHUNK_CHARS:
        boundary = remaining.rfind(" ", 0, _MAX_CHUNK_CHARS + 1)
        if boundary <= 0:
            boundary = _MAX_CHUNK_CHARS
        else:
            boundary += 1
        chunks.append(remaining[:boundary])
        remaining = remaining[boundary:]
    if remaining:
        chunks.append(remaining)
    return chunks


def _translate_chunk(
    text: str, source_language_code: str, target_language_code: str
) -> str:
    api_key = os.getenv("SARVAM_API_KEY", "").strip()
    if not api_key:
        raise APIError(503, "sarvam_not_configured")

    payload = json.dumps(
        {
            "input": text,
            "source_language_code": source_language_code,
            "target_language_code": target_language_code,
            "model": "sarvam-translate:v1",
        }
    ).encode("utf-8")
    request = Request(
        _ENDPOINT,
        data=payload,
        headers={
            "Accept": "application/json",
            "Content-Type": "application/json",
            "api-subscription-key": api_key,
        },
        method="POST",
    )
    try:
        with urlopen(request, timeout=_request_timeout()) as response:
            raw_response = response.read(65_537)
        if len(raw_response) > 65_536:
            raise APIError(502, "translation_provider_invalid_response")
        result = json.loads(raw_response)
    except HTTPError as error:
        retry_after = error.headers.get("Retry-After")
        error.close()
        logger.warning("Sarvam translation request failed with HTTP %s.", error.code)
        if error.code == 403:
            raise APIError(503, "sarvam_authentication_failed") from None
        if error.code == 429:
            headers = (
                {"Retry-After": retry_after}
                if retry_after and retry_after.isdigit()
                else {}
            )
            raise APIError(503, "sarvam_quota_exceeded", headers=headers) from None
        if error.code >= 500:
            raise APIError(503, "sarvam_provider_unavailable") from None
        raise APIError(502, "translation_request_rejected") from None
    except (URLError, TimeoutError, OSError):
        logger.warning("Sarvam translation request could not be completed.")
        raise APIError(503, "sarvam_provider_unavailable") from None
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise APIError(502, "translation_provider_invalid_response") from None

    translated_text = result.get("translated_text") if isinstance(result, dict) else None
    if (
        not isinstance(translated_text, str)
        or not translated_text.strip()
        or len(translated_text) > _MAX_OUTPUT_CHARS
    ):
        raise APIError(502, "translation_provider_invalid_response")
    return translated_text.strip()


def translate_text(
    text: str, source_language_code: str, target_language_code: str
) -> str:
    if source_language_code == target_language_code:
        return text
    chunks = _split_text(text)
    translated = [
        _translate_chunk(chunk, source_language_code, target_language_code)
        for chunk in chunks
    ]
    result = " ".join(translated)
    if not result.strip() or len(result) > _MAX_OUTPUT_CHARS:
        raise APIError(502, "translation_provider_invalid_response")
    return result


async def _read_translation_request(request: FastAPIRequest) -> dict[str, Any]:
    content_length = request.headers.get("content-length")
    if content_length is not None:
        if not content_length.isdigit():
            raise APIError(400, "invalid_translation_request")
        if int(content_length) > _MAX_REQUEST_BYTES:
            raise APIError(413, "request_too_large")

    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > _MAX_REQUEST_BYTES:
            raise APIError(413, "request_too_large")
        raw.extend(chunk)
    try:
        value = json.loads(raw)
    except (UnicodeDecodeError, ValueError, json.JSONDecodeError):
        raise APIError(400, "invalid_json") from None
    if not isinstance(value, dict):
        raise APIError(400, "invalid_translation_request")
    return value


def _validate_translation_request(
    value: dict[str, Any],
) -> tuple[str, str, str]:
    text = value.get("text")
    source_language_code = value.get("source_language_code")
    target_language_code = value.get("target_language_code")
    if (
        set(value) != {"text", "source_language_code", "target_language_code"}
        or not isinstance(text, str)
        or not 1 <= len(text.strip()) <= _MAX_INPUT_CHARS
        or not isinstance(source_language_code, str)
        or source_language_code not in SARVAM_LANGUAGE_CODES
        or not isinstance(target_language_code, str)
        or target_language_code not in SARVAM_LANGUAGE_CODES
    ):
        raise APIError(400, "invalid_translation_request")
    return text.strip(), source_language_code, target_language_code


@router.post("/translate")
async def translate(request: FastAPIRequest) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    value = await _read_translation_request(request)
    text, source_language_code, target_language_code = (
        _validate_translation_request(value)
    )
    gateway = _get_gateway_for_route("translation_database_unavailable", 503)
    await _recording_user_id(gateway, token)
    if source_language_code != target_language_code:
        await run_in_threadpool(
            enforce_engine03_rate_limit, gateway, token, "text_translate"
        )
        translated_text = await run_in_threadpool(
            translate_text, text, source_language_code, target_language_code
        )
    else:
        translated_text = text
    return JSONResponse(
        {
            "translated_text": translated_text,
            "source_language_code": source_language_code,
            "target_language_code": target_language_code,
            "model": "sarvam-translate:v1",
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post("/reports/{report_id}/translations")
async def translate_report(report_id: str, request: FastAPIRequest) -> JSONResponse:
    if _UUID_PATTERN.fullmatch(report_id) is None:
        raise APIError(400, "invalid_report_id")
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    value = await _read_translation_request(request)
    if set(value) != {"target_language_code"}:
        raise APIError(400, "invalid_translation_request")
    target_language_code = value.get("target_language_code")
    if (
        not isinstance(target_language_code, str)
        or target_language_code not in SARVAM_LANGUAGE_CODES
    ):
        raise APIError(400, "invalid_translation_request")

    gateway = _get_gateway_for_route("translation_database_unavailable", 503)
    await _recording_user_id(gateway, token)
    try:
        report = await run_in_threadpool(
            gateway.rpc,
            "rec_get_accessible_report",
            {"p_report_id": report_id},
            token,
        )
    except SupabaseHTTPError as error:
        if error.code == "42501":
            raise APIError(403, "not_authorized") from None
        logger.exception("Report translation lookup failed.")
        raise APIError(502, "report_translation_failed") from None
    except SupabaseError:
        logger.exception("Report translation lookup failed.")
        raise APIError(502, "report_translation_failed") from None
    if report is None:
        raise APIError(404, "report_not_found")
    if not isinstance(report, dict):
        logger.error("Report translation lookup returned invalid data.")
        raise APIError(502, "report_translation_failed")

    source_language_code = report.get("original_language_code")
    report_language_code = report.get("report_language_code")
    original_transcript = report.get("transcript")
    title = report.get("title")
    summary = report.get("summary")
    if (
        not isinstance(source_language_code, str)
        or source_language_code not in SARVAM_LANGUAGE_CODES
        or not isinstance(report_language_code, str)
        or report_language_code not in SARVAM_LANGUAGE_CODES
        or not isinstance(original_transcript, str)
        or not isinstance(title, str)
        or not isinstance(summary, str)
    ):
        logger.error("Report translation source data is invalid.")
        raise APIError(502, "report_translation_failed")
    if (
        source_language_code != target_language_code
        or report_language_code != target_language_code
    ):
        await run_in_threadpool(
            enforce_engine03_rate_limit, gateway, token, "text_translate"
        )
    translated = await run_in_threadpool(
        translate_text,
        original_transcript,
        source_language_code,
        target_language_code,
    )
    translated_title = await run_in_threadpool(
        translate_text, title, report_language_code, target_language_code
    )
    translated_summary = await run_in_threadpool(
        translate_text, summary, report_language_code, target_language_code
    )
    affected_people = report.get("affected_people")
    required_solution = report.get("required_solution")
    translated_affected = (
        await run_in_threadpool(
            translate_text, affected_people, report_language_code, target_language_code
        )
        if isinstance(affected_people, str) and affected_people.strip()
        else None
    )
    translated_solution = (
        await run_in_threadpool(
            translate_text, required_solution, report_language_code, target_language_code
        )
        if isinstance(required_solution, str) and required_solution.strip()
        else None
    )
    if (
        len(translated_title.strip()) > 120
        or len(translated_summary.strip()) > 800
        or (
            translated_affected is not None
            and len(translated_affected.strip()) > 500
        )
        or (
            translated_solution is not None
            and len(translated_solution.strip()) > 800
        )
    ):
        raise APIError(422, "translated_report_fields_too_long")

    try:
        stored = await run_in_threadpool(
            gateway.rpc,
            "rec_register_report_translation",
            {
                "p_report_id": report_id,
                "p_language_code": target_language_code,
                "p_translated_transcript": translated,
                "p_title": translated_title,
                "p_summary": translated_summary,
                "p_affected_people": translated_affected,
                "p_required_solution": translated_solution,
                "p_location_text": report.get("location_text"),
            },
            token,
        )
    except SupabaseHTTPError as error:
        if error.code == "42501":
            raise APIError(403, "not_authorized") from None
        logger.exception("Report translation persistence failed.")
        raise APIError(502, "report_translation_save_failed") from None
    except SupabaseError:
        logger.exception("Report translation persistence failed.")
        raise APIError(502, "report_translation_save_failed") from None
    if not isinstance(stored, dict) or stored.get("language_code") != target_language_code:
        logger.error("Report translation persistence returned invalid data.")
        raise APIError(502, "report_translation_save_failed")
    return JSONResponse(stored, status_code=201, headers={"Cache-Control": "no-store"})

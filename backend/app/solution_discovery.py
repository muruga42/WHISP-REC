from __future__ import annotations

import logging
import re
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Request
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from app.api import _get_bearer_token, _get_gateway_for_route, _recording_user_id
from app.errors import APIError, SupabaseDataError, SupabaseError, SupabaseHTTPError
from app.languages import SARVAM_LANGUAGE_CODES
from app.rate_limit import enforce_engine03_rate_limit
from app.structuring import _generate_solution_discovery_guidance
from app.supabase import SupabaseGateway

logger = logging.getLogger(__name__)
router = APIRouter()

_UUID_PATTERN = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
    re.IGNORECASE,
)
_STOP_WORDS = {
    "a", "an", "and", "are", "as", "at", "be", "been", "but", "by",
    "can", "did", "do", "does", "for", "from", "had", "has", "have",
    "he", "her", "here", "him", "his", "how", "i", "in", "into", "is",
    "it", "its", "me", "my", "of", "on", "or", "our", "ours", "she",
    "that", "the", "their", "them", "there", "they", "this", "to", "us",
    "was", "we", "were", "what", "when", "where", "which", "who", "why",
    "will", "with", "you", "your",
}
_RELATED_REPORT_LIMIT = 50
_RELATED_REPORTS_TO_CHECK = 10
_RELATED_SOLUTIONS_LIMIT = 5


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


def _report_terms(value: str) -> set[str]:
    terms = set()
    for token in re.findall(r"[^\W_]+", value.casefold(), flags=re.UNICODE):
        if len(token) < 2 or token in _STOP_WORDS:
            continue
        if len(token) > 5 and token.endswith("ing"):
            token = token[:-3]
        elif len(token) > 4 and token.endswith("ed"):
            token = token[:-2]
        elif len(token) > 4 and token.endswith("s"):
            token = token[:-1]
        terms.add(token)
    return terms


def _similarity_score(report: dict[str, Any], candidate: dict[str, Any]) -> float:
    report_terms = _report_terms(f"{report['title']} {report['summary']}")
    candidate_terms = _report_terms(
        f"{candidate.get('title', '')} {candidate.get('summary', '')}"
    )
    if not report_terms or not candidate_terms:
        return 0.0
    overlap = len(report_terms & candidate_terms)
    return 2 * overlap / (len(report_terms) + len(candidate_terms))


def _validate_report(value: object) -> bool:
    return (
        isinstance(value, dict)
        and isinstance(value.get("report_id"), str)
        and _UUID_PATTERN.fullmatch(value["report_id"]) is not None
        and isinstance(value.get("title"), str)
        and 1 <= len(value["title"]) <= 120
        and isinstance(value.get("summary"), str)
        and 1 <= len(value["summary"]) <= 800
        and isinstance(value.get("category"), str)
        and isinstance(value.get("report_language_code"), str)
        and value["report_language_code"] in SARVAM_LANGUAGE_CODES
    )


def _validate_solution_list(value: object) -> list[dict[str, Any]]:
    if (
        not isinstance(value, dict)
        or not isinstance(value.get("solutions"), list)
        or any(not isinstance(solution, dict) for solution in value["solutions"])
    ):
        logger.error("Report solution lookup returned invalid data.")
        raise APIError(502, "solution_lookup_failed")
    return value["solutions"]


def _normalize_solution(
    solution: dict[str, Any], gateway: SupabaseGateway
) -> dict[str, Any]:
    required_strings = (
        "solution_id",
        "report_id",
        "expertise",
        "approach",
        "resources",
        "timeline",
        "impact",
        "status",
        "stage",
        "created_at",
    )
    if any(not isinstance(solution.get(field), str) for field in required_strings):
        logger.error("Report solution lookup returned invalid data.")
        raise APIError(502, "solution_lookup_failed")
    try:
        UUID(solution["solution_id"])
        UUID(solution["report_id"])
    except ValueError:
        logger.error("Report solution lookup returned an invalid identifier.")
        raise APIError(502, "solution_lookup_failed") from None

    profile = solution.get("contributor_profile")
    if profile is None:
        normalized_profile = {
            "display_name": None,
            "bio": None,
            "profile_picture": None,
        }
    else:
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

        picture_url = None
        picture_path = profile.get("profile_picture_path")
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
        normalized_profile = {
            "display_name": profile.get("display_name"),
            "bio": profile.get("bio"),
            "profile_picture": picture_url,
        }

    return {
        **{
            field: solution[field]
            for field in required_strings
        },
        "contributor_profile": normalized_profile,
    }


async def _list_report_solutions(
    gateway: SupabaseGateway, report_id: str, token: str | None
) -> list[dict[str, Any]]:
    result = await _rpc(
        gateway,
        "rec_list_report_solutions",
        {"p_report_id": report_id},
        token,
        "solution_lookup_failed",
    )
    solutions = _validate_solution_list(result)
    if any(solution.get("report_id") != report_id for solution in solutions):
        logger.error("Report solution lookup returned a mismatched report ID.")
        raise APIError(502, "solution_lookup_failed")
    return solutions


def _solution_ai_context(
    report: dict[str, Any], solutions: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    return [
        {
            "solution_id": solution["solution_id"],
            "report_title": report["title"],
            "report_summary": report["summary"],
            "expertise": solution["expertise"],
            "approach": solution["approach"],
            "resources": solution["resources"],
            "timeline": solution["timeline"],
            "impact": solution["impact"],
        }
        for solution in solutions
    ]


@router.get("/reports/{report_id}/provider-matches")
async def list_provider_matches(report_id: str, request: Request) -> JSONResponse:
    if _UUID_PATTERN.fullmatch(report_id) is None:
        raise APIError(400, "invalid_report_id")
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("provider_match_lookup_unavailable", 503)
    result = await _rpc(
        gateway,
        "rec_list_provider_matches",
        {"p_report_id": report_id},
        token,
        "provider_match_lookup_failed",
    )
    if not isinstance(result, dict) or not isinstance(result.get("matches"), list):
        raise APIError(502, "provider_match_lookup_failed")
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@router.get("/reports/{report_id}/solution-discovery")
async def discover_report_solutions(report_id: str, request: Request) -> JSONResponse:
    if _UUID_PATTERN.fullmatch(report_id) is None:
        raise APIError(400, "invalid_report_id")
    if set(request.query_params) - {"language_code"}:
        raise APIError(400, "invalid_solution_discovery_request")

    token = _get_bearer_token(request)
    gateway = _get_gateway_for_route("solution_discovery_unavailable", 503)
    report = await _rpc(
        gateway,
        "rec_get_accessible_report",
        {"p_report_id": report_id},
        token,
        "report_lookup_failed",
    )
    if report is None:
        raise APIError(404, "report_not_found")
    if not _validate_report(report) or report["report_id"] != report_id:
        logger.error("Accessible report lookup returned invalid data.")
        raise APIError(502, "report_lookup_failed")

    language_code = request.query_params.get(
        "language_code", report["report_language_code"]
    )
    if language_code not in SARVAM_LANGUAGE_CODES:
        raise APIError(400, "invalid_solution_discovery_request")

    exact_solutions = [
        _normalize_solution(solution, gateway)
        for solution in await _list_report_solutions(gateway, report_id, token)
    ]

    public_result = await _rpc(
        gateway,
        "rec_list_public_reports",
        {
            "p_query": None,
            "p_category": report["category"],
            "p_location": None,
            "p_language": None,
            "p_limit": _RELATED_REPORT_LIMIT,
            "p_offset": 0,
        },
        token,
        "report_discovery_failed",
    )
    if (
        not isinstance(public_result, dict)
        or not isinstance(public_result.get("reports"), list)
        or not isinstance(public_result.get("total"), int)
        or isinstance(public_result.get("total"), bool)
        or public_result["total"] < 0
        or any(not isinstance(candidate, dict) for candidate in public_result["reports"])
    ):
        logger.error("Public report discovery returned invalid data.")
        raise APIError(502, "report_discovery_failed")

    candidates: list[tuple[float, dict[str, Any]]] = []
    for candidate in public_result["reports"]:
        candidate_id = candidate.get("report_id")
        if (
            not isinstance(candidate_id, str)
            or _UUID_PATTERN.fullmatch(candidate_id) is None
            or candidate_id == report_id
            or not isinstance(candidate.get("title"), str)
            or not 1 <= len(candidate["title"]) <= 120
            or not isinstance(candidate.get("summary"), str)
            or not 1 <= len(candidate["summary"]) <= 800
            or candidate.get("category") != report["category"]
        ):
            continue
        score = _similarity_score(report, candidate)
        if score >= 0.12:
            candidates.append((score, candidate))
    candidates.sort(key=lambda item: (-item[0], item[1]["report_id"]))

    related_solutions: list[dict[str, Any]] = []
    related_ai_context: list[dict[str, Any]] = []
    for _, candidate in candidates[:_RELATED_REPORTS_TO_CHECK]:
        candidate_id = candidate["report_id"]
        try:
            candidate_solutions = await _list_report_solutions(
                gateway, candidate_id, token
            )
        except APIError as error:
            if error.status_code != 403:
                raise
            logger.info("Skipping a report that is no longer publicly accessible.")
            continue
        solutions = [
            _normalize_solution(solution, gateway) for solution in candidate_solutions
        ]
        if not solutions:
            continue
        related_solutions.append(
            {
                "report": {
                    "report_id": candidate_id,
                    "title": candidate["title"],
                    "summary": candidate["summary"],
                    "category": candidate["category"],
                },
                "solutions": solutions,
            }
        )
        related_ai_context.extend(_solution_ai_context(candidate, solutions))
        if len(related_solutions) >= _RELATED_SOLUTIONS_LIMIT:
            break

    ai_context = _solution_ai_context(report, exact_solutions)
    ai_context.extend(related_ai_context)
    ai_context = ai_context[:20]
    guidance = None
    ai_error = None
    retry_after_seconds = None
    if token is None:
        ai_error = "unauthenticated"
    else:
        try:
            await _recording_user_id(gateway, token)
            await run_in_threadpool(
                enforce_engine03_rate_limit, gateway, token, "report_structure"
            )
            guidance = await run_in_threadpool(
                _generate_solution_discovery_guidance,
                report,
                ai_context,
                language_code,
            )
        except APIError as error:
            ai_error = error.code
            retry_after = error.headers.get("Retry-After")
            if retry_after and retry_after.isdigit():
                retry_after_seconds = int(retry_after)

    return JSONResponse(
        {
            "related_solutions": related_solutions,
            "ai_guidance": guidance,
            "ai_error": ai_error,
            "retry_after_seconds": retry_after_seconds,
        },
        headers={"Cache-Control": "no-store"},
    )

import json
import logging
import math
import re
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, Request
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse, Response

from app.audio import AUDIO_MAX_BYTES, InvalidSpeechAudio, inspect_audio
from app.errors import (
    APIError,
    SupabaseDataError,
    SupabaseError,
    SupabaseHTTPError,
    SupabaseNotConfigured,
)
from app.languages import SARVAM_LANGUAGE_CODES
from app.rate_limit import enforce_engine03_rate_limit
from app.supabase import SupabaseGateway, create_gateway
from app.taxonomy import PROBLEM_STATUSES, SUBCATEGORIES_BY_CATEGORY

logger = logging.getLogger(__name__)
router = APIRouter()

USER_ROLES = {
    "Citizen",
    "Farmer",
    "Shop Owner",
    "Student",
    "Developer",
    "Engineer",
    "NGO",
    "Expert",
}
PLATFORM_ROLES = USER_ROLES | {"Administrator"}
USER_CAPABILITIES = {
    "citizen",
    "individual_solver",
    "developer",
    "researcher",
    "student",
}
REPORTING_PRIVACY = {"public", "private", "anonymous"}
ORGANIZATION_TYPES = {"ngo", "government", "company"}
CATEGORIES_BY_SCOPE = {
    "public": {
        "water",
        "roads",
        "electricity",
        "sanitation",
        "transport",
        "safety",
    },
    "personal": {
        "education",
        "health",
        "career",
        "finance",
        "accessibility",
        "legal",
    },
    "business": {
        "customers",
        "marketing",
        "operations",
        "staffing",
        "funding",
        "compliance",
    },
}
_UUID_PATTERN = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
    re.IGNORECASE,
)
_PROFILE_PICTURE_PATTERN = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)",
    re.IGNORECASE,
)
_TAG_PATTERN = re.compile(r"[a-z0-9][a-z0-9_-]{0,30}")
_PUBLIC_REPORT_LIST_FIELDS = (
    "report_id",
    "title",
    "summary",
    "category",
    "location_text",
    "original_language_code",
    "report_language_code",
    "status",
    "created_at",
)
_RECORDING_MAX_BYTES = AUDIO_MAX_BYTES
_RECORDING_MEDIA_TYPES = {
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/mp4": "mp4",
    "audio/wav": "wav",
}


@router.get("/identity")
async def identity(request: Request) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("identity_lookup_failed", 500)
    try:
        result = await run_in_threadpool(gateway.get_identity, token)
    except SupabaseError:
        logger.exception("Identity lookup failed.")
        raise APIError(500, "identity_lookup_failed") from None
    if result is None:
        raise APIError(401, "unauthenticated")
    if result["user"]["accountStatus"] != "active":
        raise APIError(403, "account_disabled")
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@router.post("/auth/register")
async def register(request: Request) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    value = await _read_object(request, "invalid_request")
    full_name = value.get("fullName")
    roles = value.get("roles")
    capabilities = value.get("capabilities", ["citizen"])
    privacy = value.get("reportingPrivacy")
    if (
        not _bounded_string(full_name, 2, 100)
        or not isinstance(roles, list)
        or not 1 <= len(roles) <= len(USER_ROLES)
        or any(not isinstance(role, str) or role not in USER_ROLES for role in roles)
        or len(set(roles)) != len(roles)
        or not isinstance(capabilities, list)
        or not 1 <= len(capabilities) <= len(USER_CAPABILITIES)
        or any(
            not isinstance(capability, str)
            or capability not in USER_CAPABILITIES
            for capability in capabilities
        )
        or len(set(capabilities)) != len(capabilities)
        or not isinstance(privacy, str)
        or privacy not in REPORTING_PRIVACY
        or value.get("acceptedTerms") is not True
    ):
        raise APIError(400, "invalid_registration")

    gateway = _get_gateway_for_route("registration_completion_failed", 502)
    try:
        auth_user = await run_in_threadpool(gateway.get_auth_user, token)
        if auth_user is None:
            raise APIError(401, "unauthenticated")
        await run_in_threadpool(
            gateway.rpc,
            "complete_my_identity_registration",
            {
                "p_full_name": full_name.strip(),
                "p_roles": roles,
                "p_reporting_privacy": privacy,
                "p_terms_accepted": True,
                "p_capabilities": capabilities,
            },
            token,
        )
    except APIError:
        raise
    except SupabaseError:
        logger.exception("Registration completion failed.")
        raise APIError(502, "registration_completion_failed") from None
    return JSONResponse({"ok": True})


@router.patch("/profile")
async def update_profile(request: Request) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    value = await _read_object(request, "invalid_request")
    gateway = _get_gateway_for_route("profile_update_failed", 502)
    identity_result = await _identity_for_route(
        gateway, token, "profile_update_failed", 502
    )
    if identity_result is None:
        raise APIError(401, "unauthenticated")
    if identity_result["user"]["accountStatus"] != "active":
        raise APIError(403, "account_disabled")

    full_name = value.get("fullName")
    bio_value = value.get("bio")
    bio = bio_value.strip() if isinstance(bio_value, str) else None
    language = value.get("preferredLanguage")
    privacy = value.get("reportingPrivacy")
    picture = value.get("profilePicturePath")
    roles = value.get("roles")
    capabilities = value.get("capabilities")
    user_id = identity_result["user"]["id"]
    if (
        not _bounded_string(full_name, 2, 100)
        or (bio is not None and len(bio) > 500)
        or not isinstance(language, str)
        or language not in {"en", "hi"}
        or not isinstance(privacy, str)
        or privacy not in REPORTING_PRIVACY
        or "profilePicturePath" not in value
        or not _valid_profile_picture(picture, user_id)
        or not isinstance(roles, list)
        or not 1 <= len(roles) <= len(USER_ROLES)
        or any(not isinstance(role, str) or role not in USER_ROLES for role in roles)
        or len(set(roles)) != len(roles)
        or (
            capabilities is not None
            and (
                not isinstance(capabilities, list)
                or not 1 <= len(capabilities) <= len(USER_CAPABILITIES)
                or any(
                    not isinstance(capability, str)
                    or capability not in USER_CAPABILITIES
                    for capability in capabilities
                )
                or len(set(capabilities)) != len(capabilities)
            )
        )
    ):
        raise APIError(400, "invalid_profile")

    try:
        await run_in_threadpool(
            gateway.rpc,
            "update_my_identity_profile",
            {
                "p_full_name": full_name.strip(),
                "p_bio": bio,
                "p_preferred_language": language,
                "p_reporting_privacy": privacy,
                "p_profile_picture": picture,
                "p_roles": roles,
                "p_capabilities": capabilities,
            },
            token,
        )
    except SupabaseError:
        logger.exception("Profile update failed.")
        raise APIError(502, "profile_update_failed") from None
    return JSONResponse({"ok": True})


@router.get("/organizations")
async def list_my_organizations(request: Request) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("organization_lookup_failed", 500)
    identity_result = await _identity_for_route(
        gateway, token, "organization_lookup_failed", 500
    )
    if identity_result is None:
        raise APIError(401, "unauthenticated")
    if identity_result["user"]["accountStatus"] != "active":
        raise APIError(403, "account_disabled")
    if not identity_result["user"]["termsAcceptedAt"]:
        raise APIError(403, "registration_incomplete")

    try:
        result = await run_in_threadpool(
            gateway.rpc, "list_my_organizations", {}, token
        )
    except SupabaseError:
        logger.exception("Organization lookup failed.")
        raise APIError(500, "organization_lookup_failed") from None
    if not isinstance(result, list) or not all(
        _is_organization_summary(item) for item in result
    ):
        logger.error("Supabase returned invalid organization summaries.")
        raise APIError(502, "organization_lookup_failed")
    return JSONResponse(
        {"organizations": result},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/organizations")
async def create_organization(request: Request) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("organization_create_failed", 502)
    identity_result = await _identity_for_route(
        gateway, token, "organization_create_failed", 502
    )
    if identity_result is None:
        raise APIError(401, "unauthenticated")
    if identity_result["user"]["accountStatus"] != "active":
        raise APIError(403, "account_disabled")
    if not identity_result["user"]["termsAcceptedAt"]:
        raise APIError(403, "registration_incomplete")

    value = await _read_object(request, "invalid_organization")
    name = value.get("name")
    organization_type = value.get("organizationType")
    description = value.get("description")
    website = value.get("website")
    region = value.get("region")
    if (
        not _bounded_string(name, 2, 160)
        or not isinstance(organization_type, str)
        or organization_type not in ORGANIZATION_TYPES
        or not _bounded_string(description, 20, 2000)
        or (
            website is not None
            and (
                not _bounded_string(website, 9, 500)
                or not website.startswith("https://")
                or any(character.isspace() for character in website)
            )
        )
        or not _bounded_string(region, 2, 160)
    ):
        raise APIError(400, "invalid_organization")

    try:
        organization_id = await run_in_threadpool(
            gateway.rpc,
            "create_my_organization",
            {
                "p_name": name.strip(),
                "p_organization_type": organization_type,
                "p_description": description.strip(),
                "p_website": website.strip() if isinstance(website, str) else None,
                "p_region": region.strip(),
            },
            token,
        )
    except SupabaseHTTPError as error:
        if error.code == "42501":
            raise APIError(403, "forbidden") from None
        logger.exception("Organization creation failed.")
        raise APIError(502, "organization_create_failed") from None
    except SupabaseError:
        logger.exception("Organization creation failed.")
        raise APIError(502, "organization_create_failed") from None
    if not isinstance(organization_id, str) or _UUID_PATTERN.fullmatch(
        organization_id
    ) is None:
        logger.error("Supabase returned an invalid organization ID.")
        raise APIError(502, "organization_create_failed")
    return JSONResponse({"organizationId": organization_id}, status_code=201)


@router.post("/organizations/{organization_id}/verification")
async def submit_organization_verification(
    organization_id: str, request: Request
) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    if _UUID_PATTERN.fullmatch(organization_id) is None:
        raise APIError(400, "invalid_organization_id")
    gateway = _get_gateway_for_route("verification_submission_failed", 502)
    identity_result = await _identity_for_route(
        gateway, token, "verification_submission_failed", 502
    )
    if identity_result is None:
        raise APIError(401, "unauthenticated")
    if identity_result["user"]["accountStatus"] != "active":
        raise APIError(403, "account_disabled")
    if not identity_result["user"]["termsAcceptedAt"]:
        raise APIError(403, "registration_incomplete")

    try:
        await run_in_threadpool(
            gateway.rpc,
            "submit_my_organization_verification",
            {"p_organization_id": organization_id},
            token,
        )
    except SupabaseHTTPError as error:
        if error.code == "42501":
            raise APIError(403, "forbidden") from None
        logger.exception("Organization verification submission failed.")
        raise APIError(409, "verification_submission_failed") from None
    except SupabaseError:
        logger.exception("Organization verification submission failed.")
        raise APIError(502, "verification_submission_failed") from None
    return JSONResponse({"ok": True})


@router.post("/provider-authorizations")
async def submit_provider_authorization(request: Request) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    value = await _read_object(request, "invalid_provider_authorization")
    provider_role = value.get("providerRole")
    organization_id = value.get("organizationId")
    scopes = value.get("scopes", [])
    categories = value.get("categories", [])
    skills = value.get("skills", [])
    if (
        set(value) - {"providerRole", "organizationId", "scopes", "categories", "skills"}
        or provider_role not in {
            "COMMUNITY_CONTRIBUTOR",
            "SPECIALIST",
            "RESEARCHER",
            "VERIFIED_NGO",
            "VERIFIED_GOVERNMENT_ORGANIZATION",
        }
        or (
            organization_id is not None
            and (
                not isinstance(organization_id, str)
                or _UUID_PATTERN.fullmatch(organization_id) is None
            )
        )
        or any(
            not isinstance(values, list)
            or any(not isinstance(item, str) for item in values)
            for values in (scopes, categories, skills)
        )
    ):
        raise APIError(400, "invalid_provider_authorization")
    gateway = _get_gateway_for_route("provider_authorization_failed", 502)
    await _recording_user_id(gateway, token)
    result = await run_in_threadpool(
        gateway.rpc,
        "rec_submit_provider_authorization",
        {
            "p_provider_role": provider_role,
            "p_organization_id": organization_id,
            "p_scopes": scopes,
            "p_categories": categories,
            "p_skills": skills,
        },
        token,
    )
    if not isinstance(result, str) or _UUID_PATTERN.fullmatch(result) is None:
        raise APIError(502, "provider_authorization_failed")
    return JSONResponse({"authorizationId": result, "status": "pending"}, status_code=201)


@router.get("/admin/provider-authorizations")
async def list_provider_authorizations(request: Request) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("provider_authorization_lookup_failed", 500)
    result = await run_in_threadpool(
        gateway.rpc,
        "rec_list_provider_authorizations",
        {},
        token,
    )
    if not isinstance(result, list):
        raise APIError(502, "provider_authorization_lookup_failed")
    return JSONResponse(
        {"authorizations": result},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/admin/provider-authorizations/{authorization_id}/review")
async def review_provider_authorization(
    authorization_id: str, request: Request
) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    if _UUID_PATTERN.fullmatch(authorization_id) is None:
        raise APIError(400, "invalid_provider_authorization_id")
    value = await _read_object(request, "invalid_provider_authorization_review")
    decision = value.get("decision")
    note = value.get("note")
    if (
        set(value) - {"decision", "note"}
        or decision not in {"approved", "rejected", "revoked"}
        or (note is not None and not _bounded_string(note, 3, 1000))
    ):
        raise APIError(400, "invalid_provider_authorization_review")
    gateway = _get_gateway_for_route("provider_authorization_review_failed", 502)
    result = await run_in_threadpool(
        gateway.rpc,
        "rec_review_provider_authorization",
        {
            "p_authorization_id": authorization_id,
            "p_decision": decision,
            "p_note": note,
        },
        token,
    )
    if not isinstance(result, dict):
        raise APIError(502, "provider_authorization_review_failed")
    return JSONResponse(result)


@router.get("/admin/users")
async def list_admin_users(request: Request) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("admin_lookup_failed", 500)
    identity_result = await _identity_for_route(
        gateway, token, "admin_lookup_failed", 500
    )
    if identity_result is None:
        raise APIError(401, "unauthenticated")
    if identity_result["user"]["accountStatus"] != "active":
        raise APIError(403, "account_disabled")
    if not identity_result["isAdministrator"]:
        raise APIError(403, "forbidden")

    try:
        users, profiles, roles = await run_in_threadpool(
            _load_admin_users, gateway, token
        )
    except SupabaseError:
        logger.exception("Admin user lookup failed.")
        raise APIError(500, "admin_lookup_failed") from None

    result = []
    for user in users:
        user_id = user.get("id")
        result.append(
            {
                **user,
                "profile": next(
                    (profile for profile in profiles if profile.get("user_id") == user_id),
                    None,
                ),
                "roles": [
                    role.get("role")
                    for role in roles
                    if role.get("user_id") == user_id
                    and isinstance(role.get("role"), str)
                ],
            }
        )
    return JSONResponse(
        {"users": result, "total": len(result)},
        headers={"Cache-Control": "no-store"},
    )


@router.patch("/admin/users")
async def update_admin_user(request: Request) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("admin_lookup_failed", 500)
    identity_result = await _identity_for_route(
        gateway, token, "admin_lookup_failed", 500
    )
    if identity_result is None:
        raise APIError(401, "unauthenticated")
    if identity_result["user"]["accountStatus"] != "active":
        raise APIError(403, "account_disabled")
    if not identity_result["isAdministrator"]:
        raise APIError(403, "forbidden")

    value = await _read_object(request, "invalid_request")
    user_id = value.get("userId")
    account_status = value.get("accountStatus")
    status_provided = "accountStatus" in value
    roles_provided = "roles" in value
    raw_roles = value.get("roles")
    roles: list[str] | None = None
    if roles_provided:
        if (
            not isinstance(raw_roles, list)
            or not 1 <= len(raw_roles) <= len(PLATFORM_ROLES)
            or any(
                not isinstance(role, str) or role not in PLATFORM_ROLES
                for role in raw_roles
            )
            or len(set(raw_roles)) != len(raw_roles)
        ):
            raise APIError(400, "invalid_admin_update")
        roles = raw_roles
    if (
        not isinstance(user_id, str)
        or _UUID_PATTERN.fullmatch(user_id) is None
        or (
            status_provided
            and (
                not isinstance(account_status, str)
                or account_status not in {"active", "suspended", "disabled"}
            )
        )
        or (not status_provided and not roles_provided)
    ):
        raise APIError(400, "invalid_admin_update")
    if (
        user_id == identity_result["user"]["id"]
        and account_status in {"suspended", "disabled"}
    ):
        raise APIError(403, "cannot_suspend_self")

    try:
        await run_in_threadpool(
            gateway.rpc,
            "admin_update_user",
            {
                "p_user_id": user_id,
                "p_account_status": account_status if status_provided else None,
                "p_roles": roles,
            },
            token,
        )
    except SupabaseHTTPError as error:
        if error.code == "42501":
            raise APIError(403, "forbidden") from None
        logger.exception("Administrative user update failed.")
        raise APIError(502, "admin_update_failed") from None
    except SupabaseError:
        logger.exception("Administrative user update failed.")
        raise APIError(502, "admin_update_failed") from None
    return JSONResponse({"ok": True})


@router.get("/admin/organizations")
async def list_organization_verification_queue(request: Request) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("organization_queue_failed", 500)
    identity_result = await _identity_for_route(
        gateway, token, "organization_queue_failed", 500
    )
    if identity_result is None:
        raise APIError(401, "unauthenticated")
    if identity_result["user"]["accountStatus"] != "active":
        raise APIError(403, "account_disabled")
    if not identity_result["isAdministrator"]:
        raise APIError(403, "forbidden")

    try:
        result = await run_in_threadpool(
            gateway.rpc, "list_organization_verification_queue", {}, token
        )
    except SupabaseError:
        logger.exception("Organization verification queue lookup failed.")
        raise APIError(500, "organization_queue_failed") from None
    if not isinstance(result, list) or not all(
        _is_organization_verification_item(item) for item in result
    ):
        logger.error("Supabase returned invalid organization verification items.")
        raise APIError(502, "organization_queue_failed")
    return JSONResponse(
        {"organizations": result},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/admin/organizations/{organization_id}/verification")
async def review_organization_verification(
    organization_id: str, request: Request
) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    if _UUID_PATTERN.fullmatch(organization_id) is None:
        raise APIError(400, "invalid_organization_id")
    gateway = _get_gateway_for_route("organization_review_failed", 502)
    identity_result = await _identity_for_route(
        gateway, token, "organization_review_failed", 502
    )
    if identity_result is None:
        raise APIError(401, "unauthenticated")
    if identity_result["user"]["accountStatus"] != "active":
        raise APIError(403, "account_disabled")
    if not identity_result["isAdministrator"]:
        raise APIError(403, "forbidden")

    value = await _read_object(request, "invalid_verification_review")
    decision = value.get("decision")
    note = value.get("note")
    if (
        not isinstance(decision, str)
        or decision not in {"verified", "rejected"}
        or not _bounded_string(note, 5, 1000)
    ):
        raise APIError(400, "invalid_verification_review")
    try:
        await run_in_threadpool(
            gateway.rpc,
            "review_organization_verification",
            {
                "p_organization_id": organization_id,
                "p_decision": decision,
                "p_note": note.strip(),
            },
            token,
        )
    except SupabaseHTTPError as error:
        if error.code == "42501":
            raise APIError(403, "forbidden") from None
        logger.exception("Organization verification review failed.")
        raise APIError(409, "organization_review_failed") from None
    except SupabaseError:
        logger.exception("Organization verification review failed.")
        raise APIError(502, "organization_review_failed") from None
    return JSONResponse({"ok": True})


@router.post("/reports")
async def submit_report(request: Request) -> JSONResponse:
    value = await _read_object(request, "invalid_report")
    if not _is_report(value):
        raise APIError(400, "invalid_report")

    gateway = _get_gateway_for_route("supabase_not_configured", 503)
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    identity_result = await _identity_for_route(
        gateway, token, "report_submission_failed", 502
    )
    if identity_result is None:
        raise APIError(401, "unauthenticated")
    if identity_result["user"]["accountStatus"] != "active":
        raise APIError(403, "account_disabled")
    if not identity_result["user"]["termsAcceptedAt"]:
        raise APIError(403, "registration_incomplete")

    report = {
        "scope": value["scope"],
        "category": value["category"],
        "transcript": value["transcript"],
        "title": value["title"],
        "summary": value["summary"],
        "severity": value["severity"],
        "severity_reason": value["severity_reason"],
        "location_text": value["location_text"],
        "lat": value["lat"],
        "lng": value["lng"],
        "responsible_party": value["responsible_party"],
        "language": value["detected_language"],
        "tags": value["tags"],
        "visibility": value["visibility"],
        "consent": value["consent"],
        "original_language_code": value.get(
            "original_language_code", "en-IN"
        ),
        "target_language_code": value.get(
            "target_language_code",
            value.get("report_language_code", "en-IN"),
        ),
        "report_language_code": value.get(
            "report_language_code",
            value.get("target_language_code", "en-IN"),
        ),
        "source_transcript": value.get(
            "source_transcript", value["transcript"]
        ),
        "translated_transcript": value.get(
            "translated_transcript", value["transcript"]
        ),
        "report_language_transcript": value.get(
            "report_language_transcript", value["transcript"]
        ),
        "affected_people": value.get("affected_people"),
        "required_solution": value.get("required_solution"),
        "evidence_files": value.get("evidence_files", []),
        "subcategory": value.get("subcategory"),
        "required_skills": value.get("required_skills", []),
        "industry": value.get("industry"),
        "problem_status": value.get(
            "problem_status", "INSUFFICIENT_INFORMATION"
        ),
        "missing_information": value.get("missing_information", []),
        "occurrence_at": value.get("occurrence_at"),
        "knowledge_report": (
            value["knowledge_report"]
            if isinstance(value.get("knowledge_report"), dict)
            else {}
        ),
        "report_type": value.get("report_type", "problem"),
    }
    try:
        result = await run_in_threadpool(
            gateway.rpc,
            "rec_submit_multilingual_report",
            {"p_report": report},
            token,
        )
    except SupabaseHTTPError as error:
        if error.code == "42501":
            raise APIError(403, "not_authorized") from None
        logger.exception("Report submission failed.")
        raise APIError(502, "report_submission_failed") from None
    except SupabaseError:
        logger.exception("Report submission failed.")
        raise APIError(502, "report_submission_failed") from None

    if (
        not isinstance(result, dict)
        or not isinstance(result.get("cluster_id"), str)
        or not isinstance(result.get("already_reported"), bool)
        or not _is_number(result.get("report_count"))
        or not _is_number(result.get("unique_contributor_count"))
        or (
            not result.get("already_reported")
            and (
                not isinstance(result.get("report_id"), str)
                or _UUID_PATTERN.fullmatch(result["report_id"]) is None
            )
        )
    ):
        logger.error("Report submission returned an invalid response shape.")
        raise APIError(502, "report_submission_failed")
    return JSONResponse(result)


@router.get("/reports")
async def list_public_reports(request: Request) -> JSONResponse:
    params = request.query_params
    query = params.get("q")
    category = params.get("category")
    location = params.get("location")
    language = params.get("language")
    try:
        limit = int(params.get("limit", "20"))
        offset = int(params.get("offset", "0"))
    except ValueError:
        raise APIError(400, "invalid_report_filters") from None
    categories = set().union(*CATEGORIES_BY_SCOPE.values())
    if (
        (query is not None and not 1 <= len(query.strip()) <= 120)
        or (category is not None and category not in categories)
        or (location is not None and not 1 <= len(location.strip()) <= 160)
        or (language is not None and language not in SARVAM_LANGUAGE_CODES)
        or not 1 <= limit <= 50
        or not 0 <= offset <= 100_000
    ):
        raise APIError(400, "invalid_report_filters")

    gateway = _get_gateway_for_route("report_discovery_unavailable", 503)
    token = _get_bearer_token(request)
    try:
        result = await run_in_threadpool(
            gateway.rpc,
            "rec_list_public_reports",
            {
                "p_query": query.strip() if query else None,
                "p_category": category,
                "p_location": location.strip() if location else None,
                "p_language": language,
                "p_limit": limit,
                "p_offset": offset,
            },
            token,
        )
    except SupabaseError:
        logger.exception("Public report discovery failed.")
        raise APIError(502, "report_discovery_failed") from None
    if (
        not isinstance(result, dict)
        or not isinstance(result.get("reports"), list)
        or not isinstance(result.get("total"), int)
        or isinstance(result.get("total"), bool)
        or result["total"] < 0
        or any(not isinstance(report, dict) for report in result["reports"])
    ):
        logger.error("Public report discovery returned invalid data.")
        raise APIError(502, "report_discovery_failed")

    public_reports = []
    for report in result["reports"]:
        if (
            not isinstance(report, dict)
            or not isinstance(report.get("report_id"), str)
            or _UUID_PATTERN.fullmatch(report["report_id"]) is None
            or any(
                not isinstance(report.get(field), str)
                for field in (
                    "title",
                    "summary",
                    "category",
                    "original_language_code",
                    "report_language_code",
                    "status",
                    "created_at",
                )
            )
            or "location_text" not in report
            or (
                report["location_text"] is not None
                and not isinstance(report["location_text"], str)
            )
        ):
            logger.error("Public report discovery returned invalid data.")
            raise APIError(502, "report_discovery_failed")
        public_reports.append(
            {field: report[field] for field in _PUBLIC_REPORT_LIST_FIELDS}
        )

    return JSONResponse(
        {"reports": public_reports, "total": result["total"]},
        headers={"Cache-Control": "no-store"},
    )


@router.get("/community-reports")
async def list_community_reports(request: Request) -> JSONResponse:
    params = request.query_params
    query = params.get("q")
    scope = params.get("scope")
    category = params.get("category")
    location = params.get("location")
    status = params.get("status")
    sort = params.get("sort", "newest")
    try:
        limit = int(params.get("limit", "20"))
        offset = int(params.get("offset", "0"))
    except ValueError:
        raise APIError(400, "invalid_community_report_filters") from None

    categories = set().union(*CATEGORIES_BY_SCOPE.values())
    statuses = {"open", "in_progress", "resolved", "closed"}
    if (
        (query is not None and not 1 <= len(query.strip()) <= 120)
        or (scope is not None and scope not in CATEGORIES_BY_SCOPE)
        or (category is not None and category not in categories)
        or (location is not None and not 1 <= len(location.strip()) <= 160)
        or (status is not None and status not in statuses)
        or sort not in {"newest", "oldest"}
        or not 1 <= limit <= 50
        or not 0 <= offset <= 100_000
    ):
        raise APIError(400, "invalid_community_report_filters")

    gateway = _get_gateway_for_route("community_report_discovery_unavailable", 503)
    token = _get_bearer_token(request)
    try:
        result = await run_in_threadpool(
            gateway.rpc,
            "rec_list_community_reports",
            {
                "p_query": query.strip() if query else None,
                "p_scope": scope,
                "p_category": category,
                "p_location": location.strip() if location else None,
                "p_status": status,
                "p_sort": sort,
                "p_limit": limit,
                "p_offset": offset,
            },
            token,
        )
    except SupabaseError:
        logger.exception("Community report discovery failed.")
        raise APIError(502, "community_report_discovery_failed") from None

    if (
        not isinstance(result, dict)
        or not isinstance(result.get("reports"), list)
        or not isinstance(result.get("total"), int)
        or isinstance(result.get("total"), bool)
        or result["total"] < len(result["reports"])
    ):
        logger.error("Community report discovery returned invalid data.")
        raise APIError(502, "community_report_discovery_failed")

    public_reports = []
    for report in result["reports"]:
        if (
            not isinstance(report, dict)
            or not isinstance(report.get("report_id"), str)
            or _UUID_PATTERN.fullmatch(report["report_id"]) is None
            or (
                report.get("scope") != "public"
                and report.get("report_type") != "knowledge"
            )
            or report.get("publication_status") != "PUBLISHED"
            or not _bounded_string(report.get("title"), 3, 120)
            or not _bounded_string(report.get("description"), 1, 20_000)
            or (
                report.get("report_type") != "knowledge"
                and report.get("category") not in CATEGORIES_BY_SCOPE["public"]
            )
            or (
                report.get("location_text") is not None
                and not _bounded_string(report.get("location_text"), 1, 160)
            )
            or report.get("original_language_code") not in SARVAM_LANGUAGE_CODES
            or report.get("report_language_code") not in SARVAM_LANGUAGE_CODES
            or report.get("status") not in statuses
            or not isinstance(report.get("created_at"), str)
            or not isinstance(report.get("published_at"), str)
        ):
            logger.error("Community report discovery returned unsafe or invalid data.")
            raise APIError(502, "community_report_discovery_failed")
        public_reports.append(
            {
                "report_id": report["report_id"],
                "scope": (
                    "knowledge"
                    if report.get("report_type") == "knowledge"
                    else "public"
                ),
                "title": report["title"],
                "description": report["description"],
                "category": report["category"],
                "location_text": report["location_text"],
                "original_language_code": report["original_language_code"],
                "report_language_code": report["report_language_code"],
                "publication_status": "PUBLISHED",
                "status": report["status"],
                "created_at": report["created_at"],
                "published_at": report["published_at"],
                "knowledge_report": report.get("knowledge_report", {}),
                "report_type": (
                    "knowledge"
                    if report.get("report_type") == "knowledge"
                    else "problem"
                ),
                "contributor_label": (
                    report["contributor_label"]
                    if isinstance(report.get("contributor_label"), str)
                    else "Community contributor"
                ),
            }
        )

    return JSONResponse(
        {"reports": public_reports, "total": result["total"]},
        headers={"Cache-Control": "no-store"},
    )


@router.get("/reports/{report_id}")
async def get_report(report_id: str, request: Request) -> JSONResponse:
    if _UUID_PATTERN.fullmatch(report_id) is None:
        raise APIError(400, "invalid_report_id")
    gateway = _get_gateway_for_route("report_lookup_unavailable", 503)
    token = _get_bearer_token(request)
    try:
        result = await run_in_threadpool(
            gateway.rpc,
            "rec_get_accessible_report",
            {"p_report_id": report_id},
            token,
        )
    except SupabaseHTTPError as error:
        if error.code == "42501":
            raise APIError(403, "not_authorized") from None
        logger.exception("Report lookup failed.")
        raise APIError(502, "report_lookup_failed") from None
    except SupabaseError:
        logger.exception("Report lookup failed.")
        raise APIError(502, "report_lookup_failed") from None
    if result is None:
        raise APIError(404, "report_not_found")
    if not isinstance(result, dict):
        logger.error("Report lookup returned invalid data.")
        raise APIError(502, "report_lookup_failed")
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@router.post("/reports/{report_id}/publish")
async def publish_report(report_id: str, request: Request) -> JSONResponse:
    if _UUID_PATTERN.fullmatch(report_id) is None:
        raise APIError(400, "invalid_report_id")
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("report_publish_unavailable", 503)
    await _recording_user_id(gateway, token)
    try:
        result = await run_in_threadpool(
            gateway.rpc,
            "rec_publish_report",
            {"p_report_id": report_id},
            token,
        )
    except SupabaseHTTPError as error:
        if error.code == "42501":
            raise APIError(403, "not_authorized") from None
        logger.exception("Report publishing failed.")
        raise APIError(502, "report_publish_failed") from None
    except SupabaseError:
        logger.exception("Report publishing failed.")
        raise APIError(502, "report_publish_failed") from None
    if not isinstance(result, dict):
        raise APIError(502, "report_publish_failed")
    if (
        result.get("report_id") != report_id
        or result.get("publication_status") != "PUBLISHED"
        or not isinstance(result.get("published_at"), str)
        or not isinstance(result.get("visibility"), str)
    ):
        raise APIError(502, "report_publish_failed")
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@router.post("/solutions")
async def submit_solution(request: Request) -> JSONResponse:
    value = await _read_object(request, "invalid_solution")
    if (
        not isinstance(value.get("cluster_id"), str)
        or _UUID_PATTERN.fullmatch(value["cluster_id"]) is None
        or not _bounded_string(value.get("expertise"), 2, 300)
        or not _bounded_string(value.get("approach"), 5, 2000)
        or not _bounded_string(value.get("resources"), 2, 1000)
        or not _bounded_string(value.get("timeline"), 2, 200)
        or not _bounded_string(value.get("impact"), 5, 1000)
    ):
        raise APIError(400, "invalid_solution")

    gateway = _get_gateway_for_route("supabase_not_configured", 503)
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    identity_result = await _identity_for_route(
        gateway, token, "solution_submission_failed", 502
    )
    if identity_result is None:
        raise APIError(401, "unauthenticated")
    if identity_result["user"]["accountStatus"] != "active":
        raise APIError(403, "account_disabled")
    if not identity_result["user"]["termsAcceptedAt"]:
        raise APIError(403, "registration_incomplete")

    solution = {
        "cluster_id": value["cluster_id"],
        "expertise": value["expertise"],
        "approach": value["approach"],
        "resources": value["resources"],
        "timeline": value["timeline"],
        "impact": value["impact"],
    }
    try:
        result = await run_in_threadpool(
            gateway.rpc, "rec_submit_solution", {"p_solution": solution}, token
        )
    except SupabaseHTTPError as error:
        if error.code == "42501":
            raise APIError(403, "not_authorized") from None
        logger.exception("Solution submission failed.")
        raise APIError(502, "solution_submission_failed") from None
    except SupabaseError:
        logger.exception("Solution submission failed.")
        raise APIError(502, "solution_submission_failed") from None

    if (
        not isinstance(result, dict)
        or result.get("status") != "proposed"
        or result.get("stage") != "discovered"
    ):
        logger.error("Solution submission returned an invalid response shape.")
        raise APIError(502, "solution_submission_failed")
    return JSONResponse(result)


@router.get("/clusters/{cluster_id}")
async def get_cluster(cluster_id: str, request: Request) -> JSONResponse:
    if _UUID_PATTERN.fullmatch(cluster_id) is None:
        raise APIError(400, "invalid_cluster_id")
    gateway = _get_gateway_for_route("supabase_not_configured", 503)
    token = _get_bearer_token(request)
    try:
        result = await run_in_threadpool(
            gateway.rpc,
            "rec_get_cluster",
            {"p_cluster_id": cluster_id},
            token,
        )
    except SupabaseError:
        logger.exception("Cluster lookup failed.")
        raise APIError(502, "cluster_lookup_failed") from None
    if result is None:
        raise APIError(404, "cluster_not_found")
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


def _is_public_cluster_list(value: Any) -> bool:
    if not isinstance(value, dict):
        return False
    clusters = value.get("clusters")
    total = value.get("total")
    if (
        not isinstance(clusters, list)
        or type(total) is not int
        or total < len(clusters)
    ):
        return False
    for cluster in clusters:
        if not isinstance(cluster, dict):
            return False
        if (
            not isinstance(cluster.get("id"), str)
            or _UUID_PATTERN.fullmatch(cluster["id"]) is None
            or cluster.get("scope") != "public"
            or cluster.get("category") not in CATEGORIES_BY_SCOPE["public"]
            or not _bounded_string(cluster.get("label"), 1, 160)
            or type(cluster.get("report_count")) is not int
            or cluster["report_count"] < 0
            or type(cluster.get("unique_contributor_count")) is not int
            or cluster["unique_contributor_count"] < 0
            or cluster.get("status") not in {"open", "closed"}
            or not isinstance(cluster.get("created_at"), str)
            or not isinstance(cluster.get("updated_at"), str)
        ):
            return False
    return True


@router.get("/clusters")
async def list_public_clusters(request: Request) -> JSONResponse:
    query_params = request.query_params
    if set(query_params.keys()) - {"q", "category", "limit", "offset"}:
        raise APIError(400, "invalid_discovery_query")

    query = query_params.get("q", "").strip()
    category = query_params.get("category")
    limit_value = query_params.get("limit", "24")
    offset_value = query_params.get("offset", "0")
    if (
        len(query) > 80
        or (
            category is not None
            and category not in CATEGORIES_BY_SCOPE["public"]
        )
        or re.fullmatch(r"[0-9]{1,2}", limit_value) is None
        or re.fullmatch(r"[0-9]{1,4}", offset_value) is None
        or not 1 <= int(limit_value) <= 50
        or not 0 <= int(offset_value) <= 5000
    ):
        raise APIError(400, "invalid_discovery_query")

    gateway = _get_gateway_for_route("discovery_unavailable", 503)
    try:
        result = await run_in_threadpool(
            gateway.rpc,
            "rec_list_public_clusters",
            {
                "p_query": query or None,
                "p_category": category,
                "p_limit": int(limit_value),
                "p_offset": int(offset_value),
            },
            _get_bearer_token(request),
        )
    except SupabaseError:
        logger.exception("Public cluster discovery failed.")
        raise APIError(502, "discovery_failed") from None
    if not _is_public_cluster_list(result):
        logger.error("Public cluster discovery returned invalid data.")
        raise APIError(502, "discovery_failed")
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@router.post("/recordings")
async def upload_recording(request: Request) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("recording_upload_failed", 503)
    user_id = await _recording_user_id(gateway, token)
    await run_in_threadpool(
        enforce_engine03_rate_limit, gateway, token, "recording_upload"
    )

    content_length = request.headers.get("content-length")
    if content_length is not None and re.fullmatch(r"[0-9]+", content_length) is None:
        raise APIError(400, "invalid_recording")
    if content_length is not None and int(content_length) > _RECORDING_MAX_BYTES:
        raise APIError(413, "recording_too_large")

    content_type = (
        request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    )
    extension = _RECORDING_MEDIA_TYPES.get(content_type)
    duration_header = request.headers.get("x-recording-duration-ms", "")
    if (
        extension is None
        or re.fullmatch(r"[0-9]{1,10}", duration_header) is None
        or int(duration_header) > 2_147_483_647
    ):
        raise APIError(400, "invalid_recording")

    audio = await _read_limited_request_body(
        request, _RECORDING_MAX_BYTES, "recording_too_large"
    )
    if not audio:
        raise APIError(400, "invalid_recording")
    try:
        import av
    except ImportError:
        raise APIError(503, "audio_validation_unavailable") from None
    try:
        duration_ms = inspect_audio(audio, av, content_type)
    except InvalidSpeechAudio:
        raise APIError(422, "invalid_recording_audio") from None
    if duration_ms > 2_147_483_647:
        raise APIError(422, "invalid_recording_audio")

    recording_id = str(uuid4())
    storage_path = f"{user_id}/{recording_id}.{extension}"
    try:
        uploaded = await run_in_threadpool(
            gateway.upload_storage_object,
            "voice-recordings",
            storage_path,
            token,
            content_type,
            audio,
        )
        if not isinstance(uploaded, dict):
            raise SupabaseDataError("Supabase Storage returned an invalid upload.")
    except SupabaseHTTPError as error:
        if error.status_code in {401, 403}:
            raise APIError(403, "not_authorized") from None
        logger.exception("Voice recording upload failed.")
        raise APIError(502, "recording_upload_failed") from None
    except SupabaseError:
        logger.exception("Voice recording upload failed.")
        raise APIError(502, "recording_upload_failed") from None

    try:
        registered = await run_in_threadpool(
            gateway.rpc,
            "register_my_voice_recording",
            {
                "p_recording_id": recording_id,
                "p_storage_path": storage_path,
                "p_content_type": content_type,
                "p_file_size_bytes": len(audio),
                "p_duration_ms": duration_ms,
            },
            token,
        )
    except SupabaseError as error:
        await _delete_uploaded_recording(gateway, storage_path, token)
        if isinstance(error, SupabaseHTTPError) and error.status_code in {401, 403}:
            raise APIError(403, "not_authorized") from None
        logger.exception("Voice recording metadata save failed.")
        raise APIError(502, "recording_save_failed") from None

    if (
        not isinstance(registered, dict)
        or registered.get("id") != recording_id
        or registered.get("content_type") != content_type
        or not isinstance(registered.get("file_size_bytes"), int)
        or isinstance(registered.get("file_size_bytes"), bool)
        or registered.get("file_size_bytes") != len(audio)
        or not isinstance(registered.get("duration_ms"), int)
        or isinstance(registered.get("duration_ms"), bool)
        or registered.get("duration_ms") != duration_ms
        or not isinstance(registered.get("created_at"), str)
        or not registered["created_at"]
    ):
        await _delete_uploaded_recording(gateway, storage_path, token)
        logger.error("Voice recording registration returned invalid metadata.")
        raise APIError(502, "recording_save_failed")

    return JSONResponse(
        {"recording": _recording_handoff(registered)},
        status_code=201,
        headers={"Cache-Control": "no-store"},
    )


@router.get("/recordings")
async def list_recordings(request: Request) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("recording_lookup_failed", 503)
    user_id = await _recording_user_id(gateway, token)
    try:
        rows = await run_in_threadpool(
            gateway.select,
            "voice_recordings",
            token,
            {
                "select": "id,user_id,storage_path,content_type,file_size_bytes,duration_ms,created_at",
                "user_id": f"eq.{user_id}",
                "order": "created_at.desc",
            },
        )
    except SupabaseError:
        logger.exception("Voice recording list failed.")
        raise APIError(502, "recording_lookup_failed") from None

    try:
        recordings = [
            _recording_handoff(_recording_from_row(row, user_id)) for row in rows
        ]
    except SupabaseDataError:
        logger.exception("Supabase returned invalid voice recording metadata.")
        raise APIError(502, "recording_lookup_failed") from None
    return JSONResponse(
        {"recordings": recordings},
        headers={"Cache-Control": "no-store"},
    )


@router.get("/recordings/{recording_id}/audio")
async def get_recording_audio(recording_id: str, request: Request) -> Response:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    if _UUID_PATTERN.fullmatch(recording_id) is None:
        raise APIError(400, "invalid_recording_id")
    gateway = _get_gateway_for_route("recording_lookup_failed", 503)
    user_id = await _recording_user_id(gateway, token)
    try:
        rows = await run_in_threadpool(
            gateway.select,
            "voice_recordings",
            token,
            {
                "select": "id,user_id,storage_path,content_type,file_size_bytes,duration_ms,created_at",
                "id": f"eq.{recording_id}",
                "user_id": f"eq.{user_id}",
                "limit": "1",
            },
        )
    except SupabaseError:
        logger.exception("Voice recording lookup failed.")
        raise APIError(502, "recording_lookup_failed") from None
    if not rows:
        raise APIError(404, "recording_not_found")
    try:
        recording = _recording_from_row(rows[0], user_id)
    except SupabaseDataError:
        logger.exception("Supabase returned invalid voice recording metadata.")
        raise APIError(502, "recording_lookup_failed") from None

    try:
        audio = await run_in_threadpool(
            gateway.download_storage_object,
            "voice-recordings",
            rows[0]["storage_path"],
            token,
        )
    except SupabaseHTTPError as error:
        if error.status_code == 404:
            raise APIError(404, "recording_not_found") from None
        logger.exception("Voice recording retrieval failed.")
        raise APIError(502, "recording_retrieval_failed") from None
    except SupabaseError:
        logger.exception("Voice recording retrieval failed.")
        raise APIError(502, "recording_retrieval_failed") from None
    if len(audio) != recording["file_size_bytes"]:
        logger.error("Retrieved voice recording size did not match its metadata.")
        raise APIError(502, "recording_retrieval_failed")

    extension = _RECORDING_MEDIA_TYPES[recording["content_type"]]
    return Response(
        content=audio,
        media_type=recording["content_type"],
        headers={
            "Cache-Control": "private, no-store",
            "Content-Disposition": f'inline; filename="recording.{extension}"',
            "X-Content-Type-Options": "nosniff",
        },
    )


def api_error_response(error: APIError) -> JSONResponse:
    return JSONResponse(
        {"error": error.code},
        status_code=error.status_code,
        headers=error.headers,
    )


def _get_gateway_for_route(error_code: str, status_code: int) -> SupabaseGateway:
    try:
        return create_gateway()
    except SupabaseNotConfigured:
        raise APIError(status_code, error_code) from None


async def _identity_for_route(
    gateway: SupabaseGateway, token: str, error_code: str, status_code: int
) -> dict[str, Any] | None:
    try:
        return await run_in_threadpool(gateway.get_identity, token)
    except SupabaseError:
        logger.exception("Authenticated identity lookup failed.")
        raise APIError(status_code, error_code) from None


async def _recording_user_id(gateway: SupabaseGateway, token: str) -> str:
    identity_result = await _identity_for_route(
        gateway, token, "recording_authentication_failed", 502
    )
    if identity_result is None:
        raise APIError(401, "unauthenticated")
    if identity_result["user"]["accountStatus"] != "active":
        raise APIError(403, "account_disabled")
    if not identity_result["user"]["termsAcceptedAt"]:
        raise APIError(403, "registration_incomplete")
    return identity_result["user"]["id"]


def _recording_handoff(recording: dict[str, Any]) -> dict[str, Any]:
    recording_id = recording["id"]
    return {
        "recording_id": recording_id,
        "content_type": recording["content_type"],
        "size_bytes": recording["file_size_bytes"],
        "duration_ms": recording["duration_ms"],
        "created_at": recording["created_at"],
        "audio_url": f"/v1/recordings/{recording_id}/audio",
    }


def _recording_from_row(row: dict[str, Any], user_id: str) -> dict[str, Any]:
    recording_id = row.get("id")
    content_type = row.get("content_type")
    extension = (
        _RECORDING_MEDIA_TYPES.get(content_type)
        if isinstance(content_type, str)
        else None
    )
    storage_path = row.get("storage_path")
    size_bytes = row.get("file_size_bytes")
    duration_ms = row.get("duration_ms")
    if (
        not isinstance(recording_id, str)
        or _UUID_PATTERN.fullmatch(recording_id) is None
        or row.get("user_id") != user_id
        or extension is None
        or storage_path != f"{user_id}/{recording_id}.{extension}"
        or not isinstance(size_bytes, int)
        or isinstance(size_bytes, bool)
        or not 1 <= size_bytes <= _RECORDING_MAX_BYTES
        or not isinstance(duration_ms, int)
        or isinstance(duration_ms, bool)
        or not 0 <= duration_ms <= 2_147_483_647
        or not isinstance(row.get("created_at"), str)
        or not row["created_at"]
    ):
        raise SupabaseDataError("Supabase returned invalid voice recording metadata.")
    return {
        "id": recording_id,
        "content_type": content_type,
        "file_size_bytes": size_bytes,
        "duration_ms": duration_ms,
        "created_at": row["created_at"],
        "storage_path": storage_path,
    }


async def _delete_uploaded_recording(
    gateway: SupabaseGateway, storage_path: str, token: str
) -> None:
    try:
        await run_in_threadpool(
            gateway.delete_storage_object, "voice-recordings", storage_path, token
        )
    except SupabaseError:
        logger.exception("Orphaned voice recording cleanup failed.")


async def _read_object(request: Request, invalid_shape_code: str) -> dict[str, Any]:
    try:
        raw = await request.body()
        value = json.loads(raw)
    except (UnicodeDecodeError, ValueError, json.JSONDecodeError):
        raise APIError(400, "invalid_json") from None
    if not isinstance(value, dict):
        raise APIError(400, invalid_shape_code)
    return value


async def _read_limited_request_body(
    request: Request, maximum_bytes: int, too_large_code: str
) -> bytes:
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > maximum_bytes:
            raise APIError(413, too_large_code)
        raw.extend(chunk)
    return bytes(raw)


def _get_bearer_token(request: Request) -> str | None:
    authorization = request.headers.get("authorization", "")
    match = re.fullmatch(r"Bearer\s+(.+)", authorization, re.IGNORECASE)
    return match.group(1).strip() if match and match.group(1).strip() else None


def _bounded_string(value: Any, minimum: int, maximum: int) -> bool:
    return (
        isinstance(value, str)
        and minimum <= len(value.strip()) <= maximum
    )


def _is_organization_summary(value: Any) -> bool:
    return (
        isinstance(value, dict)
        and isinstance(value.get("id"), str)
        and _UUID_PATTERN.fullmatch(value["id"]) is not None
        and _bounded_string(value.get("name"), 2, 160)
        and isinstance(value.get("organization_type"), str)
        and value["organization_type"] in ORGANIZATION_TYPES
        and _bounded_string(value.get("description"), 20, 2000)
        and (
            value.get("website") is None
            or (
                isinstance(value.get("website"), str)
                and value["website"].startswith("https://")
            )
        )
        and _bounded_string(value.get("region"), 2, 160)
        and isinstance(value.get("verification_status"), str)
        and value["verification_status"]
        in {"unverified", "pending", "verified", "rejected"}
        and (
            value.get("verification_submitted_at") is None
            or isinstance(value.get("verification_submitted_at"), str)
        )
        and (
            value.get("verification_reviewed_at") is None
            or isinstance(value.get("verification_reviewed_at"), str)
        )
        and (
            value.get("verification_note") is None
            or isinstance(value.get("verification_note"), str)
        )
        and isinstance(value.get("member_role"), str)
        and value["member_role"] in {"owner", "admin", "member"}
        and isinstance(value.get("created_at"), str)
    )


def _is_organization_verification_item(value: Any) -> bool:
    return (
        isinstance(value, dict)
        and isinstance(value.get("id"), str)
        and _UUID_PATTERN.fullmatch(value["id"]) is not None
        and _bounded_string(value.get("name"), 2, 160)
        and isinstance(value.get("organization_type"), str)
        and value["organization_type"] in ORGANIZATION_TYPES
        and _bounded_string(value.get("description"), 20, 2000)
        and (
            value.get("website") is None
            or (
                isinstance(value.get("website"), str)
                and value["website"].startswith("https://")
            )
        )
        and _bounded_string(value.get("region"), 2, 160)
        and isinstance(value.get("created_by"), str)
        and _UUID_PATTERN.fullmatch(value["created_by"]) is not None
        and isinstance(value.get("verification_submitted_at"), str)
    )


def _valid_profile_picture(value: Any, user_id: str) -> bool:
    if value is None:
        return True
    if not isinstance(value, str):
        return False
    prefix = f"{user_id}/"
    if not value.startswith(prefix):
        return False
    return _PROFILE_PICTURE_PATTERN.fullmatch(value[len(prefix) :]) is not None


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _valid_coordinates(value: dict[str, Any]) -> bool:
    latitude = value.get("lat")
    longitude = value.get("lng")
    if latitude is None and longitude is None:
        return True
    return (
        _is_number(latitude)
        and _is_number(longitude)
        and -90 <= latitude <= 90
        and -180 <= longitude <= 180
    )


def _is_valid_knowledge_report(value: object) -> bool:
    if value is None:
        return True
    if not isinstance(value, dict):
        return False
    text_limits = {
        "knowledge_title": (1, 120),
        "main_topic": (1, 120),
        "background_context": (0, 2000),
        "detailed_explanation": (1, 2000),
        "original_transcript": (1, 20000),
        "ai_summary": (1, 800),
    }
    if any(
        not isinstance(value.get(field), str)
        or not minimum <= len(value[field].strip()) <= maximum
        for field, (minimum, maximum) in text_limits.items()
    ):
        return False
    list_fields = (
        "key_insights",
        "experiences_shared",
        "problems_identified",
        "methods_approaches",
        "solutions_discussed",
        "results_reported",
        "lessons_learned",
        "important_warnings",
        "different_perspectives",
        "unanswered_questions",
    )
    return all(
        isinstance(value.get(field), list)
        and len(value[field]) <= 20
        and all(
            isinstance(item, str) and 1 <= len(item.strip()) <= 500
            for item in value[field]
        )
        for field in list_fields
    )


def _is_report(value: dict[str, Any]) -> bool:
    if value.get("report_type", "problem") not in {"problem", "knowledge"}:
        return False
    scope = value.get("scope")
    if (
        not isinstance(scope, str)
        or scope not in CATEGORIES_BY_SCOPE
        or not isinstance(value.get("category"), str)
        or value.get("category") not in CATEGORIES_BY_SCOPE[scope]
        or not _bounded_string(value.get("transcript"), 5, 6000)
        or not _bounded_string(value.get("title"), 3, 120)
        or not _bounded_string(value.get("summary"), 10, 800)
        or type(value.get("severity")) is not int
        or not 1 <= value["severity"] <= 5
        or not _bounded_string(value.get("severity_reason"), 3, 300)
        or any(
            field not in value
            for field in ("location_text", "responsible_party", "lat", "lng")
        )
        or not (
            value.get("responsible_party") is None
            or _bounded_string(value.get("responsible_party"), 2, 120)
        )
        or not _bounded_string(value.get("detected_language"), 2, 40)
        or not isinstance(value.get("tags"), list)
        or not 3 <= len(value["tags"]) <= 6
        or any(
            not isinstance(tag, str)
            or tag != tag.lower()
            or _TAG_PATTERN.fullmatch(tag) is None
            for tag in value["tags"]
        )
        or len(set(value["tags"])) != len(value["tags"])
        or not isinstance(value.get("visibility"), str)
        or value.get("visibility") not in {"private", "community"}
        or value.get("consent") is not True
        or not _valid_coordinates(value)
        or (
            "original_language_code" in value
            and (
                not isinstance(value["original_language_code"], str)
                or value["original_language_code"] not in SARVAM_LANGUAGE_CODES
            )
        )
        or (
            "target_language_code" in value
            and (
                not isinstance(value["target_language_code"], str)
                or value["target_language_code"] not in SARVAM_LANGUAGE_CODES
            )
        )
        or (
            "report_language_code" in value
            and (
                not isinstance(value["report_language_code"], str)
                or value["report_language_code"] not in SARVAM_LANGUAGE_CODES
            )
        )
        or (
            "source_transcript" in value
            and not _bounded_string(value["source_transcript"], 5, 6000)
        )
        or (
            "translated_transcript" in value
            and not _bounded_string(value["translated_transcript"], 5, 20000)
        )
        or (
            "report_language_transcript" in value
            and not _bounded_string(value["report_language_transcript"], 5, 20000)
        )
        or (
            "affected_people" in value
            and value["affected_people"] is not None
            and not _bounded_string(value["affected_people"], 2, 500)
        )
        or (
            "required_solution" in value
            and value["required_solution"] is not None
            and not _bounded_string(value["required_solution"], 2, 800)
        )
        or (
            "knowledge_report" in value
            and not _is_valid_knowledge_report(value["knowledge_report"])
        )
        or (
            "evidence_files" in value
            and (
                not isinstance(value["evidence_files"], list)
                or len(value["evidence_files"]) > 10
                or any(
                    not isinstance(file_id, str)
                    or _UUID_PATTERN.fullmatch(file_id) is None
                    for file_id in value["evidence_files"]
                )
            )
        )
        or (
            "subcategory" in value
            and value["subcategory"] is not None
            and (
                not isinstance(value["subcategory"], str)
                or value["subcategory"] not in SUBCATEGORIES_BY_CATEGORY.get(
                    value.get("category"), ()
                )
            )
        )
        or (
            "required_skills" in value
            and (
                not isinstance(value["required_skills"], list)
                or len(value["required_skills"]) > 12
                or any(
                    not isinstance(skill, str)
                    or not 2 <= len(skill.strip()) <= 80
                    for skill in value["required_skills"]
                )
            )
        )
        or (
            "industry" in value
            and value["industry"] is not None
            and not _bounded_string(value["industry"], 2, 120)
        )
        or (
            "problem_status" in value
            and (
                not isinstance(value["problem_status"], str)
                or value["problem_status"] not in PROBLEM_STATUSES
            )
        )
        or (
            "missing_information" in value
            and (
                not isinstance(value["missing_information"], list)
                or len(value["missing_information"]) > 10
                or any(
                    not isinstance(item, str)
                    or not 2 <= len(item.strip()) <= 300
                    for item in value["missing_information"]
                )
            )
        )
        or (
            "occurrence_at" in value
            and value["occurrence_at"] is not None
            and not isinstance(value["occurrence_at"], str)
        )
    ):
        return False
    location = value.get("location_text")
    if scope == "public":
        return _bounded_string(location, 2, 160)
    return location is None and value.get("lat") is None and value.get("lng") is None


def _load_admin_users(
    gateway: SupabaseGateway, token: str
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    users = gateway.select(
        "users",
        token,
        {
            "select": "id,email,full_name,account_status,created_at,updated_at",
            "order": "created_at.desc",
            "limit": "1000",
        },
    )
    profiles = gateway.select(
        "user_profiles",
        token,
        {"select": "user_id,preferred_language,reporting_privacy", "limit": "1000"},
    )
    roles = gateway.select(
        "user_roles", token, {"select": "user_id,role", "limit": "1000"}
    )
    return users, profiles, roles

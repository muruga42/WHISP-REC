import logging

from app.errors import APIError, SupabaseError
from app.supabase import SupabaseGateway

logger = logging.getLogger(__name__)


def enforce_engine03_rate_limit(
    gateway: SupabaseGateway, token: str, action: str
) -> None:
    try:
        result = gateway.rpc(
            "consume_my_engine03_rate_limit",
            {"p_action": action},
            token,
        )
    except SupabaseError:
        logger.exception("Engine 03 rate-limit check failed.")
        raise APIError(503, "rate_limit_service_unavailable") from None

    if (
        not isinstance(result, list)
        or len(result) != 1
        or not isinstance(result[0], dict)
        or type(result[0].get("allowed")) is not bool
        or not isinstance(result[0].get("retry_after_seconds"), int)
        or isinstance(result[0].get("retry_after_seconds"), bool)
        or result[0]["retry_after_seconds"] < 0
    ):
        logger.error("Supabase returned invalid Engine 03 rate-limit data.")
        raise APIError(503, "rate_limit_service_unavailable")

    limit = result[0]
    if not limit["allowed"]:
        raise APIError(
            429,
            "rate_limit_exceeded",
            headers={"Retry-After": str(max(1, limit["retry_after_seconds"]))},
        )

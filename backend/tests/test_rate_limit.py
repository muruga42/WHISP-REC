import unittest

from app.errors import APIError, SupabaseHTTPError
from app.rate_limit import enforce_engine03_rate_limit


class FakeGateway:
    def __init__(self, result: object = None, error: Exception | None = None) -> None:
        self.result = result
        self.error = error
        self.calls: list[tuple[str, dict, str | None]] = []

    def rpc(self, name: str, params: dict, token: str | None = None) -> object:
        self.calls.append((name, params, token))
        if self.error is not None:
            raise self.error
        return self.result


class Engine03RateLimitTests(unittest.TestCase):
    def test_allowed_request_uses_authenticated_database_rpc(self) -> None:
        gateway = FakeGateway([{"allowed": True, "retry_after_seconds": 18}])

        enforce_engine03_rate_limit(gateway, "caller-jwt", "speech_transcribe")

        self.assertEqual(
            gateway.calls,
            [
                (
                    "consume_my_engine03_rate_limit",
                    {"p_action": "speech_transcribe"},
                    "caller-jwt",
                )
            ],
        )

    def test_limit_response_uses_retry_after_header(self) -> None:
        gateway = FakeGateway([{"allowed": False, "retry_after_seconds": 18}])

        with self.assertRaises(APIError) as raised:
            enforce_engine03_rate_limit(gateway, "caller-jwt", "report_structure")

        self.assertEqual(raised.exception.status_code, 429)
        self.assertEqual(raised.exception.code, "rate_limit_exceeded")
        self.assertEqual(raised.exception.headers, {"Retry-After": "18"})

    def test_database_failure_fails_closed(self) -> None:
        gateway = FakeGateway(error=SupabaseHTTPError(500, {}))

        with self.assertRaises(APIError) as raised:
            enforce_engine03_rate_limit(gateway, "caller-jwt", "recording_upload")

        self.assertEqual(raised.exception.status_code, 503)
        self.assertEqual(
            raised.exception.code, "rate_limit_service_unavailable"
        )

    def test_invalid_database_result_fails_closed(self) -> None:
        for result in (
            None,
            [],
            [{"allowed": 1, "retry_after_seconds": 10}],
            [{"allowed": True, "retry_after_seconds": -1}],
            [{"allowed": True, "retry_after_seconds": True}],
            [{"allowed": True, "retry_after_seconds": 10}, {"allowed": True}],
        ):
            with self.subTest(result=result):
                gateway = FakeGateway(result)
                with self.assertRaises(APIError) as raised:
                    enforce_engine03_rate_limit(
                        gateway, "caller-jwt", "speech_transcribe"
                    )
                self.assertEqual(raised.exception.status_code, 503)
                self.assertEqual(
                    raised.exception.code, "rate_limit_service_unavailable"
                )


if __name__ == "__main__":
    unittest.main()

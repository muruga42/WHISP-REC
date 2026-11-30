class APIError(Exception):
    def __init__(
        self,
        status_code: int,
        code: str,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(code)
        self.status_code = status_code
        self.code = code
        self.headers = headers or {}


class SupabaseError(Exception):
    pass


class SupabaseHTTPError(SupabaseError):
    def __init__(self, status_code: int, payload: object) -> None:
        super().__init__(f"Supabase returned HTTP {status_code}.")
        self.status_code = status_code
        self.payload = payload
        self.code = (
            payload.get("code")
            if isinstance(payload, dict) and isinstance(payload.get("code"), str)
            else None
        )


class SupabaseUnavailable(SupabaseError):
    pass


class SupabaseDataError(SupabaseError):
    pass


class SupabaseNotConfigured(SupabaseError):
    pass

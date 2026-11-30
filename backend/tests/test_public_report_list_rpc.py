import unittest
from urllib.parse import urlparse

from app.supabase import SupabaseConfig, SupabaseGateway

_LOCAL_QA_HOSTS = {
    "127.0.0.1",
    "::1",
    "host.docker.internal",
    "localhost",
    "kong",
    "supabase_kong_engine02-qa-final-verification",
}
_PUBLIC_REPORT_FIELDS = {
    "report_id",
    "title",
    "summary",
    "category",
    "location_text",
    "original_language_code",
    "report_language_code",
    "status",
    "created_at",
}


class PublicReportListRPCTests(unittest.TestCase):
    def test_anonymous_rpc_returns_only_legacy_public_list_fields(self) -> None:
        config = SupabaseConfig.from_environment()
        if config is None:
            self.skipTest("Supabase is not configured for local QA.")
        if urlparse(config.url).hostname not in _LOCAL_QA_HOSTS:
            self.skipTest("Supabase URL is not a local QA host.")

        result = SupabaseGateway(config).rpc(
            "rec_list_public_reports",
            {"p_limit": 1, "p_offset": 0},
        )
        self.assertIsInstance(result, dict)
        self.assertIsInstance(result.get("reports"), list)
        if not result["reports"]:
            self.skipTest("Local QA has no eligible published public reports.")
        for report in result["reports"]:
            self.assertEqual(set(report), _PUBLIC_REPORT_FIELDS)

from __future__ import annotations

import json
import os
import re
import unittest
from pathlib import Path

from app.languages import SARVAM_LANGUAGE_CODES
from app.speech import SarvamTranscriber
from app.translation import translate_text

class LiveSarvamSpeechTests(unittest.TestCase):
    def setUp(self) -> None:
        if os.getenv("WHISP_LIVE_SARVAM_TESTS") != "1":
            self.skipTest("Set WHISP_LIVE_SARVAM_TESTS=1 to call Sarvam.")
        if not os.getenv("SARVAM_API_KEY", "").strip():
            self.skipTest("SARVAM_API_KEY is not configured.")
        audio_dir = os.getenv("ENGINE03_TEST_AUDIO_DIR", "").strip()
        if not audio_dir:
            self.skipTest("ENGINE03_TEST_AUDIO_DIR is not configured.")

        self.audio_dir = Path(audio_dir).resolve()
        manifest_path = self.audio_dir / "sarvam_manifest.json"
        if not manifest_path.is_file():
            self.skipTest("sarvam_manifest.json is missing from the audio directory.")
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
            self.fail(f"Cannot read Sarvam fixture manifest ({type(error).__name__}).")
        if not isinstance(manifest, dict):
            self.fail("Sarvam fixture manifest must be a JSON object.")
        self.manifest = manifest

    def _run_case(self, case_name: str) -> None:
        case = self.manifest.get(case_name)
        if case is None:
            self.skipTest(f"Fixture metadata for {case_name} is missing.")
        if not isinstance(case, dict):
            self.fail(f"Fixture metadata for {case_name} must be an object.")

        file_name = case.get("file")
        accepted_codes = case.get("expected_language_codes")
        expected_transcript = case.get("expected_transcript")
        target_code = case.get("target_language_code")
        if (
            not isinstance(file_name, str)
            or Path(file_name).name != file_name
            or "/" in file_name
            or "\\" in file_name
            or not file_name.lower().endswith(".wav")
            or not isinstance(accepted_codes, list)
            or not accepted_codes
            or any(
                not isinstance(code, str) or code not in SARVAM_LANGUAGE_CODES
                for code in accepted_codes
            )
            or not isinstance(expected_transcript, str)
            or not expected_transcript.strip()
            or not isinstance(target_code, str)
            or target_code not in SARVAM_LANGUAGE_CODES
        ):
            self.fail(f"Fixture metadata for {case_name} is invalid.")

        audio_path = self.audio_dir / file_name
        if not audio_path.is_file():
            self.skipTest(f"Audio fixture {file_name} is missing.")
        audio = audio_path.read_bytes()
        if not audio:
            self.fail(f"Audio fixture {file_name} is empty.")

        language_hint = "mixed" if case_name in {"ta_en", "hi_en"} else None
        recognition = SarvamTranscriber().transcribe(
            audio, language_hint, "audio/wav"
        )
        self.assertEqual(recognition.model_version, "saaras:v4")
        self.assertGreater(recognition.duration_ms, 0)
        self.assertIn(recognition.detected_language, accepted_codes)

        expected_words = set(re.findall(r"[^\W_]+", expected_transcript.casefold()))
        actual_words = set(
            re.findall(r"[^\W_]+", recognition.original_transcript.casefold())
        )
        self.assertTrue(expected_words)
        self.assertGreaterEqual(
            len(expected_words & actual_words) / len(expected_words),
            0.5,
            "Live transcript did not sufficiently match the supplied reference.",
        )

        original_transcript = recognition.original_transcript
        translated_transcript = translate_text(
            original_transcript, recognition.detected_language, target_code
        )
        self.assertTrue(translated_transcript.strip())
        self.assertEqual(recognition.original_transcript, original_transcript)

    def test_tamil_speech(self) -> None:
        self._run_case("ta")

    def test_hindi_speech(self) -> None:
        self._run_case("hi")

    def test_malayalam_speech(self) -> None:
        self._run_case("ml")

    def test_telugu_speech(self) -> None:
        self._run_case("te")

    def test_bengali_speech(self) -> None:
        self._run_case("bn")

    def test_english_speech(self) -> None:
        self._run_case("en")

    def test_tamil_english_code_mix(self) -> None:
        self._run_case("ta_en")

    def test_hindi_english_code_mix(self) -> None:
        self._run_case("hi_en")


if __name__ == "__main__":
    unittest.main()

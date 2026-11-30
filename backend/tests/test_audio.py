from __future__ import annotations

import io
import unittest
from pathlib import Path

import av

from app.audio import inspect_audio


class InspectAudioTests(unittest.TestCase):
    def test_webm_without_duration_metadata_uses_decoded_samples(self) -> None:
        fixture = (
            Path(__file__).parent
            / "fixtures"
            / "chrome-microphone-recording.webm"
        )
        audio = fixture.read_bytes()
        with av.open(io.BytesIO(audio), mode="r") as container:
            stream = next(
                stream for stream in container.streams if stream.type == "audio"
            )
            self.assertIsNone(container.duration)
            self.assertIsNone(stream.duration)

        self.assertEqual(inspect_audio(audio, av, "audio/webm"), 6900)


if __name__ == "__main__":
    unittest.main()

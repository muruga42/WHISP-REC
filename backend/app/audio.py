from __future__ import annotations

import io
from typing import Any

AUDIO_MAX_BYTES = 25 * 1024 * 1024


class InvalidSpeechAudio(Exception):
    pass


def inspect_audio(
    audio: bytes, av_module: Any, content_type: str | None = None
) -> int:
    if not audio or len(audio) > AUDIO_MAX_BYTES:
        raise InvalidSpeechAudio("Audio is empty or exceeds the supported size.")
    expected_format = {
        "audio/webm": {"webm", "matroska"},
        "audio/ogg": {"ogg"},
        "audio/mp4": {"mp4", "mov", "m4a", "3gp", "3g2", "mj2"},
        "audio/wav": {"wav"},
    }.get(content_type)
    if content_type is not None and expected_format is None:
        raise InvalidSpeechAudio("The audio format is not supported.")
    try:
        with av_module.open(io.BytesIO(audio), mode="r") as container:
            if expected_format is not None and not (
                set(container.format.name.split(",")) & expected_format
            ):
                raise InvalidSpeechAudio(
                    "The audio content does not match its declared format."
                )
            audio_streams = [
                stream for stream in container.streams if stream.type == "audio"
            ]
            if not audio_streams:
                raise InvalidSpeechAudio("The file contains no audio stream.")
            stream = audio_streams[0]
            frame_count = 0
            decoded_duration_ms = 0.0
            for frame in container.decode(stream):
                frame_count += frame.samples
                if frame.sample_rate:
                    decoded_duration_ms += frame.samples * 1000 / frame.sample_rate
            duration_us = container.duration
            if duration_us is None and stream.duration is not None:
                duration_us = int(float(stream.duration * stream.time_base) * 1_000_000)
    except av_module.error.FFmpegError as error:
        raise InvalidSpeechAudio("Audio could not be decoded.") from error
    if not frame_count or decoded_duration_ms <= 0:
        raise InvalidSpeechAudio("Audio duration could not be determined.")
    if duration_us is None:
        duration_ms = round(decoded_duration_ms)
    else:
        duration_ms = round(duration_us / 1000)
    if duration_ms <= 0:
        raise InvalidSpeechAudio("Audio duration is invalid.")
    if duration_us is not None:
        tolerance_ms = max(250, round(duration_ms * 0.02))
        if abs(decoded_duration_ms - duration_ms) > tolerance_ms:
            raise InvalidSpeechAudio("Audio is truncated or has inconsistent duration.")
    return duration_ms

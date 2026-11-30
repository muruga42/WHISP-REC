from __future__ import annotations

import io
import json
import logging
import math
import os
import re
import threading
from dataclasses import dataclass
from functools import lru_cache
from importlib.metadata import PackageNotFoundError, version
from typing import Any, Protocol
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen
from uuid import uuid4

from fastapi import APIRouter, Request as FastAPIRequest
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from app.audio import (
    AUDIO_MAX_BYTES,
    InvalidSpeechAudio,
    inspect_audio as _inspect_audio,
)
from app.api import (
    _get_bearer_token,
    _get_gateway_for_route,
    _recording_user_id,
)
from app.errors import APIError, SupabaseError, SupabaseHTTPError
from app.languages import SARVAM_LANGUAGE_CODES, canonical_language_code
from app.rate_limit import enforce_engine03_rate_limit
from app.supabase import SupabaseGateway

logger = logging.getLogger(__name__)
router = APIRouter()

_AUDIO_MAX_BYTES = AUDIO_MAX_BYTES
_REQUEST_MAX_BYTES = 4096
_AUDIO_CONTENT_TYPES = {"audio/webm", "audio/ogg", "audio/mp4", "audio/wav"}
_LANGUAGE_HINTS = {code.lower() for code in SARVAM_LANGUAGE_CODES} | {
    "ta",
    "hi",
    "en",
    "hinglish",
    "mixed",
    "unknown",
}
_UUID_PATTERN = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
    re.IGNORECASE,
)
_GROUPED_NUMBER_PATTERN = re.compile(r"(?<![\w.])\d{1,3}(?:,\d{3})+(?![\w.])")


class SpeechRuntimeUnavailable(Exception):
    pass


class NoRecognizableSpeech(Exception):
    pass


class SpeechProviderNotConfigured(Exception):
    pass


class SpeechProviderUnavailable(Exception):
    pass


class SpeechProviderInvalidResponse(Exception):
    pass


class SpeechAudioTooLong(Exception):
    pass


@dataclass(frozen=True)
class SpeechSegment:
    start_ms: int
    end_ms: int
    text: str
    confidence: float | None


@dataclass(frozen=True)
class SpeechRecognition:
    original_transcript: str
    detected_language: str
    language_confidence: float | None
    segments: tuple[SpeechSegment, ...]
    overall_confidence: float | None
    duration_ms: int
    model_name: str
    model_version: str


class Transcriber(Protocol):
    def transcribe(
        self,
        audio: bytes,
        language_hint: str | None,
        content_type: str = "audio/webm",
    ) -> SpeechRecognition: ...


class FasterWhisperTranscriber:
    def __init__(self) -> None:
        self.model_name = os.getenv("ENGINE03_MODEL_NAME", "large-v3").strip()
        if not self.model_name:
            raise SpeechRuntimeUnavailable("Engine 03 model name is empty.")
        self.device = os.getenv("ENGINE03_DEVICE", "cpu").strip()
        self.compute_type = os.getenv("ENGINE03_COMPUTE_TYPE", "int8").strip()
        self.download_root = os.getenv("ENGINE03_MODEL_CACHE", "").strip() or None
        self._model: Any | None = None
        self._model_lock = threading.Lock()

    def transcribe(
        self,
        audio: bytes,
        language_hint: str | None,
        content_type: str = "audio/webm",
    ) -> SpeechRecognition:
        try:
            import av
        except ImportError as error:
            raise SpeechRuntimeUnavailable(
                "The local audio decoder is not installed."
            ) from error

        duration_ms = _inspect_audio(audio, av, content_type)
        if content_type not in _AUDIO_CONTENT_TYPES:
            raise InvalidSpeechAudio("The audio format is not supported.")
        model = self._get_model()
        canonical_hint = (
            canonical_language_code(language_hint)
            if language_hint is not None
            else None
        )
        model_language = canonical_hint.split("-", 1)[0] if canonical_hint else None
        try:
            model_segments, info = model.transcribe(
                io.BytesIO(audio),
                task="transcribe",
                language=model_language,
                beam_size=5,
            )
            recognized_segments = list(model_segments)
        except av.error.FFmpegError as error:
            raise InvalidSpeechAudio("Audio could not be decoded.") from error
        except (OSError, RuntimeError) as error:
            raise SpeechRuntimeUnavailable("The local speech model failed.") from error

        original_transcript = "".join(segment.text for segment in recognized_segments)
        if not original_transcript.strip():
            raise NoRecognizableSpeech("No recognizable speech was found.")

        language = getattr(info, "language", None)
        language_probability = getattr(info, "language_probability", None)
        if (
            not isinstance(language, str)
            or not language
            or not _is_confidence(language_probability)
        ):
            raise SpeechRuntimeUnavailable(
                "The speech model returned invalid language metadata."
            )

        speech_segments: list[SpeechSegment] = []
        for segment in recognized_segments:
            start = getattr(segment, "start", None)
            end = getattr(segment, "end", None)
            text = getattr(segment, "text", None)
            average_log_probability = getattr(segment, "avg_logprob", None)
            if (
                not isinstance(text, str)
                or not text.strip()
                or not _finite_number(start)
                or not _finite_number(end)
                or not _finite_number(average_log_probability)
            ):
                continue
            confidence = _clamp_confidence(math.exp(average_log_probability))
            speech_segments.append(
                SpeechSegment(
                    start_ms=max(0, round(start * 1000)),
                    end_ms=max(0, round(end * 1000)),
                    text=text,
                    confidence=confidence,
                )
            )

        if not speech_segments:
            raise NoRecognizableSpeech("No recognizable speech was found.")

        segments = _cover_audio_duration(speech_segments, duration_ms)
        spoken_duration_ms = sum(
            segment.end_ms - segment.start_ms
            for segment in segments
            if segment.text.strip()
        )
        if spoken_duration_ms <= 0:
            raise NoRecognizableSpeech("No recognizable speech was found.")
        overall_confidence = sum(
            segment.confidence * (segment.end_ms - segment.start_ms)
            for segment in segments
            if segment.text.strip()
        ) / spoken_duration_ms

        try:
            package_version = version("faster-whisper")
        except PackageNotFoundError as error:
            raise SpeechRuntimeUnavailable(
                "The local speech model package version is unavailable."
            ) from error

        return SpeechRecognition(
            original_transcript=original_transcript,
            detected_language=language,
            language_confidence=_clamp_confidence(language_probability),
            segments=tuple(segments),
            overall_confidence=_clamp_confidence(overall_confidence),
            duration_ms=duration_ms,
            model_name=f"faster-whisper/{self.model_name}",
            model_version=f"{self.model_name}+faster-whisper-{package_version}",
        )

    def _get_model(self) -> Any:
        if self._model is not None:
            return self._model
        with self._model_lock:
            if self._model is not None:
                return self._model
            try:
                from faster_whisper import WhisperModel
            except ImportError as error:
                raise SpeechRuntimeUnavailable(
                    "The local speech recognition model is not installed."
                ) from error
            try:
                self._model = WhisperModel(
                    self.model_name,
                    device=self.device,
                    compute_type=self.compute_type,
                    download_root=self.download_root,
                )
            except (OSError, RuntimeError, ValueError) as error:
                raise SpeechRuntimeUnavailable(
                    "The configured local speech model could not be loaded."
                ) from error
        return self._model


class SarvamTranscriber:
    endpoint = "https://api.sarvam.ai/speech-to-text"
    model_name = "sarvam/saaras:v4"
    _content_types = {
        "audio/webm": "webm",
        "audio/ogg": "ogg",
        "audio/mp4": "mp4",
        "audio/wav": "wav",
    }

    def transcribe(
        self,
        audio: bytes,
        language_hint: str | None,
        content_type: str = "audio/webm",
    ) -> SpeechRecognition:
        api_key = os.getenv("SARVAM_API_KEY", "").strip()
        if not api_key:
            raise SpeechProviderNotConfigured(
                "The Sarvam API key is not configured."
            )
        try:
            import av
        except ImportError as error:
            raise SpeechRuntimeUnavailable(
                "The local audio decoder is not installed."
            ) from error

        duration_ms = _inspect_audio(audio, av, content_type)
        if duration_ms > 30_000:
            raise SpeechAudioTooLong(
                "Sarvam REST transcription is limited to 30 seconds."
            )
        file_extension = self._content_types.get(content_type)
        if file_extension is None:
            raise InvalidSpeechAudio("The audio format is not supported.")

        language_code, mode = self._language_parameters(language_hint)
        boundary = f"whisp-{uuid4().hex}"
        body = self._multipart_body(
            boundary,
            audio,
            content_type,
            file_extension,
            language_code,
            mode,
        )
        request = Request(
            self.endpoint,
            data=body,
            headers={
                "Accept": "application/json",
                "Content-Type": f"multipart/form-data; boundary={boundary}",
                "api-subscription-key": api_key,
            },
            method="POST",
        )
        try:
            timeout = _sarvam_timeout_seconds()
            with urlopen(request, timeout=timeout) as response:
                raw_response = response.read(1_048_577)
            if len(raw_response) > 1_048_576:
                raise SpeechProviderInvalidResponse(
                    "Sarvam returned an oversized response."
                )
            result = json.loads(raw_response)
        except HTTPError as error:
            error.close()
            logger.warning("Sarvam speech request failed with HTTP %s.", error.code)
            if error.code == 403:
                raise SpeechProviderNotConfigured(
                    "Sarvam rejected the configured API key."
                ) from None
            if error.code == 429 or error.code >= 500:
                raise SpeechProviderUnavailable(
                    "Sarvam speech service is unavailable."
                ) from None
            raise SpeechProviderUnavailable(
                "Sarvam rejected the speech request."
            ) from None
        except (URLError, TimeoutError, OSError) as error:
            logger.warning("Sarvam speech request could not be completed.")
            raise SpeechProviderUnavailable(
                "Sarvam speech service is unavailable."
            ) from error
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise SpeechProviderInvalidResponse(
                "Sarvam returned invalid speech metadata."
            ) from error

        return self._recognition_from_response(result, duration_ms)

    @staticmethod
    def _language_parameters(language_hint: str | None) -> tuple[str, str]:
        if language_hint in {"hinglish", "mixed"}:
            return "unknown", "codemix"
        canonical_hint = (
            canonical_language_code(language_hint)
            if language_hint is not None
            else None
        )
        if canonical_hint:
            return canonical_hint, "transcribe"
        return "unknown", "transcribe"

    @staticmethod
    def _multipart_body(
        boundary: str,
        audio: bytes,
        content_type: str,
        file_extension: str,
        language_code: str,
        mode: str,
    ) -> bytes:
        parts = [
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="model"\r\n\r\n'
            "saaras:v4\r\n",
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="mode"\r\n\r\n'
            f"{mode}\r\n",
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="language_code"\r\n\r\n'
            f"{language_code}\r\n",
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="timestamp_granularity"\r\n\r\n'
            "segment\r\n",
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="recording.{file_extension}"\r\n'
            f"Content-Type: {content_type}\r\n\r\n",
        ]
        return (
            "".join(parts).encode("utf-8")
            + audio
            + f"\r\n--{boundary}--\r\n".encode("utf-8")
        )

    def _recognition_from_response(
        self, value: object, duration_ms: int
    ) -> SpeechRecognition:
        if not isinstance(value, dict):
            raise SpeechProviderInvalidResponse(
                "Sarvam returned invalid speech metadata."
            )
        transcript = value.get("transcript")
        language_code = value.get("language_code")
        language_probability = value.get("language_probability")
        raw_segments = value.get("segments")
        if (
            not isinstance(transcript, str)
            or not transcript.strip()
            or len(transcript) > 50_000
            or (language_code is not None and not isinstance(language_code, str))
            or (
                language_probability is not None
                and not _is_confidence(language_probability)
            )
            or not isinstance(raw_segments, list)
            or not raw_segments
        ):
            raise SpeechProviderInvalidResponse(
                "Sarvam returned incomplete speech metadata."
            )

        speech_segments: list[SpeechSegment] = []
        for segment in raw_segments:
            if not isinstance(segment, dict):
                raise SpeechProviderInvalidResponse(
                    "Sarvam returned invalid timestamp metadata."
                )
            start = segment.get("start")
            end = segment.get("end")
            text = segment.get("text")
            if (
                not _finite_number(start)
                or not _finite_number(end)
                or not isinstance(text, str)
                or start < 0
                or end <= start
                or end * 1000 > duration_ms + max(250, duration_ms * 0.02)
            ):
                raise SpeechProviderInvalidResponse(
                    "Sarvam returned invalid timestamp metadata."
                )
            speech_segments.append(
                SpeechSegment(
                    start_ms=round(start * 1000),
                    end_ms=round(end * 1000),
                    text=text,
                    confidence=None,
                )
            )

        return SpeechRecognition(
            original_transcript=transcript,
            detected_language=language_code or "und",
            language_confidence=(
                _clamp_confidence(language_probability)
                if language_probability is not None
                else None
            ),
            segments=tuple(
                _cover_audio_duration(
                    speech_segments, duration_ms, gap_confidence=None
                )
            ),
            overall_confidence=None,
            duration_ms=duration_ms,
            model_name=self.model_name,
            model_version="saaras:v4",
        )


@lru_cache(maxsize=1)
def get_transcriber() -> Transcriber:
    provider = os.getenv("ENGINE03_PROVIDER", "sarvam").strip().lower()
    if provider == "sarvam":
        return SarvamTranscriber()
    if provider == "faster-whisper":
        return FasterWhisperTranscriber()
    raise APIError(503, "speech_provider_configuration_invalid")


def _cover_audio_duration(
    speech_segments: list[SpeechSegment],
    duration_ms: int,
    gap_confidence: float | None = 0.0,
) -> list[SpeechSegment]:
    covered: list[SpeechSegment] = []
    cursor = 0
    for segment in sorted(speech_segments, key=lambda value: value.start_ms):
        start_ms = min(max(segment.start_ms, cursor), duration_ms)
        end_ms = min(max(segment.end_ms, start_ms), duration_ms)
        if start_ms > cursor:
            covered.append(SpeechSegment(cursor, start_ms, "", gap_confidence))
        if end_ms > start_ms:
            covered.append(
                SpeechSegment(start_ms, end_ms, segment.text, segment.confidence)
            )
            cursor = end_ms
    if cursor < duration_ms:
        covered.append(SpeechSegment(cursor, duration_ms, "", gap_confidence))
    return covered


def _finite_number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _is_confidence(value: object) -> bool:
    return _finite_number(value) and 0 <= value <= 1


def _is_optional_confidence(value: object) -> bool:
    return value is None or _is_confidence(value)


def _clamp_confidence(value: float) -> float:
    return round(min(1.0, max(0.0, value)), 6)


def normalise_transcript(text: str) -> str:
    normalized = re.sub(r"\s+", " ", text).strip()
    normalized = re.sub(r"\s+([,.;:!?])", r"\1", normalized)
    normalized = _GROUPED_NUMBER_PATTERN.sub(_format_indian_grouping, normalized)
    normalized = re.sub(
        r"(^|[.!?]\s+)([a-z])",
        lambda match: match.group(1) + match.group(2).upper(),
        normalized,
    )
    if normalized and normalized[-1] not in ".!?।":
        normalized += "."
    return normalized


def _format_indian_grouping(match: re.Match[str]) -> str:
    digits = match.group(0).replace(",", "")
    if len(digits) <= 3:
        return digits
    last_three = digits[-3:]
    leading = digits[:-3]
    groups: list[str] = []
    while leading:
        groups.insert(0, leading[-2:])
        leading = leading[:-2]
    return ",".join(groups + [last_three])


def _confidence_threshold() -> float:
    raw = os.getenv("ENGINE03_LOW_CONFIDENCE_THRESHOLD", "0.65").strip()
    try:
        threshold = float(raw)
    except ValueError as error:
        raise APIError(503, "speech_configuration_invalid") from error
    if not _is_confidence(threshold):
        raise APIError(503, "speech_configuration_invalid")
    return threshold


def _sarvam_timeout_seconds() -> float:
    raw = os.getenv("SARVAM_API_TIMEOUT_SECONDS", "45").strip()
    try:
        timeout = float(raw)
    except ValueError as error:
        raise SpeechProviderNotConfigured(
            "The Sarvam timeout setting is invalid."
        ) from error
    if not math.isfinite(timeout) or not 1 <= timeout <= 120:
        raise SpeechProviderNotConfigured(
            "The Sarvam timeout setting is invalid."
        )
    return timeout


def fetch_engine02_audio(audio_id: str, token: str) -> tuple[bytes, str]:
    base_url = os.getenv("ENGINE02_AUDIO_BASE_URL", "").strip()
    parsed = urlparse(base_url)
    try:
        parsed.port
    except ValueError:
        raise APIError(503, "engine02_not_configured") from None
    if (
        not base_url
        or parsed.scheme not in {"http", "https"}
        or not parsed.netloc
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
    ):
        raise APIError(503, "engine02_not_configured")

    request = Request(
        f"{base_url.rstrip('/')}/v1/recordings/{audio_id}/audio",
        headers={"Authorization": f"Bearer {token}", "Accept": "audio/*"},
    )
    try:
        with urlopen(request, timeout=30) as response:
            content_type = response.headers.get_content_type().lower()
            if content_type not in _AUDIO_CONTENT_TYPES:
                raise APIError(422, "invalid_audio")
            content_length = response.headers.get("Content-Length")
            if content_length and content_length.isdigit() and int(content_length) > _AUDIO_MAX_BYTES:
                raise APIError(413, "audio_too_large")
            audio = response.read(_AUDIO_MAX_BYTES + 1)
    except HTTPError as error:
        if error.code == 404:
            raise APIError(404, "recording_not_found") from None
        logger.exception("Engine 02 audio retrieval failed.")
        raise APIError(502, "engine02_audio_unavailable") from None
    except (URLError, TimeoutError, OSError) as error:
        logger.exception("Engine 02 audio retrieval failed.")
        raise APIError(502, "engine02_audio_unavailable") from error
    if len(audio) > _AUDIO_MAX_BYTES:
        raise APIError(413, "audio_too_large")
    return audio, content_type


def _validate_speech_request(value: dict[str, Any]) -> tuple[str, str | None]:
    audio_id = value.get("audio_id")
    language_hint = value.get("language_hint")
    if (
        not isinstance(audio_id, str)
        or _UUID_PATTERN.fullmatch(audio_id) is None
        or set(value) - {"audio_id", "language_hint"}
        or (
            language_hint is not None
            and (
                not isinstance(language_hint, str)
                or language_hint.lower() not in _LANGUAGE_HINTS
            )
        )
    ):
        raise APIError(400, "invalid_speech_request")
    return audio_id, language_hint.lower() if language_hint else None


def _validate_reprocess_request(value: dict[str, Any]) -> str:
    language_override = value.get("language_override")
    if (
        set(value) != {"language_override"}
        or not isinstance(language_override, str)
        or language_override.lower() not in _LANGUAGE_HINTS
    ):
        raise APIError(400, "invalid_speech_request")
    return language_override.lower()


async def _read_speech_object(request: FastAPIRequest) -> dict[str, Any]:
    content_length = request.headers.get("content-length")
    if content_length is not None:
        if not content_length.isdigit():
            raise APIError(400, "invalid_speech_request")
        if int(content_length) > _REQUEST_MAX_BYTES:
            raise APIError(413, "request_too_large")

    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > _REQUEST_MAX_BYTES:
            raise APIError(413, "request_too_large")
        raw.extend(chunk)
    try:
        value = json.loads(raw)
    except (UnicodeDecodeError, ValueError, json.JSONDecodeError):
        raise APIError(400, "invalid_json") from None
    if not isinstance(value, dict):
        raise APIError(400, "invalid_speech_request")
    return value


def _serialize_result(
    transcript_id: str,
    audio_id: str,
    recognition: SpeechRecognition,
    threshold: float,
) -> dict[str, Any]:
    return {
        "transcript_id": transcript_id,
        "audio_id": audio_id,
        "original_transcript": recognition.original_transcript,
        "normalised_transcript": normalise_transcript(
            recognition.original_transcript
        ),
        "detected_language": recognition.detected_language,
        "language_confidence": recognition.language_confidence,
        "segments": [
            {
                "start": round(segment.start_ms / 1000, 3),
                "end": round(segment.end_ms / 1000, 3),
                "text": segment.text,
                "confidence": segment.confidence,
            }
            for segment in recognition.segments
        ],
        "overall_confidence": recognition.overall_confidence,
        "low_confidence": (
            recognition.overall_confidence < threshold
            if recognition.overall_confidence is not None
            else None
        ),
        "model_name": recognition.model_name,
        "model_version": recognition.model_version,
    }


def _validate_recognition(recognition: SpeechRecognition) -> None:
    if (
        not isinstance(recognition.original_transcript, str)
        or not recognition.original_transcript.strip()
        or not isinstance(recognition.detected_language, str)
        or not recognition.detected_language
        or not _is_optional_confidence(recognition.language_confidence)
        or not _is_optional_confidence(recognition.overall_confidence)
        or not recognition.segments
        or recognition.duration_ms <= 0
        or not isinstance(recognition.model_name, str)
        or not recognition.model_name
        or not isinstance(recognition.model_version, str)
        or not recognition.model_version
    ):
        raise SpeechRuntimeUnavailable("The speech model returned invalid results.")
    cursor = 0
    for segment in recognition.segments:
        if (
            not isinstance(segment, SpeechSegment)
            or segment.start_ms != cursor
            or segment.end_ms <= segment.start_ms
            or not isinstance(segment.text, str)
            or not _is_optional_confidence(segment.confidence)
        ):
            raise SpeechRuntimeUnavailable("The speech model returned invalid segments.")
        cursor = segment.end_ms
    if cursor != recognition.duration_ms:
        raise SpeechRuntimeUnavailable("Speech segments do not cover the audio.")


async def _save_transcript(
    gateway: SupabaseGateway,
    token: str,
    audio_id: str,
    recognition: SpeechRecognition,
    threshold: float,
    reprocess_of: str | None,
) -> dict[str, Any]:
    _validate_recognition(recognition)
    transcript_id = str(uuid4())
    segments = [
        {
            "start_ms": segment.start_ms,
            "end_ms": segment.end_ms,
            "text": segment.text,
            "confidence": segment.confidence,
        }
        for segment in recognition.segments
    ]
    try:
        stored = await run_in_threadpool(
            gateway.rpc,
            "register_my_transcript",
            {
                "p_transcript_id": transcript_id,
                "p_audio_id": audio_id,
                "p_reprocess_of": reprocess_of,
                "p_original_text": recognition.original_transcript,
                "p_normalised_text": normalise_transcript(
                    recognition.original_transcript
                ),
                "p_detected_language": recognition.detected_language,
                "p_language_confidence": recognition.language_confidence,
                "p_overall_confidence": recognition.overall_confidence,
                "p_low_confidence": (
                    recognition.overall_confidence < threshold
                    if recognition.overall_confidence is not None
                    else None
                ),
                "p_confidence_threshold": threshold,
                "p_audio_duration_ms": recognition.duration_ms,
                "p_model_name": recognition.model_name,
                "p_model_version": recognition.model_version,
                "p_segments": segments,
            },
            token,
        )
    except SupabaseHTTPError as error:
        if error.status_code in {401, 403}:
            raise APIError(403, "not_authorized") from None
        logger.exception("Speech transcript save failed.")
        raise APIError(502, "transcript_save_failed") from None
    except SupabaseError:
        logger.exception("Speech transcript save failed.")
        raise APIError(502, "transcript_save_failed") from None

    if (
        not isinstance(stored, dict)
        or stored.get("id") != transcript_id
        or stored.get("audio_id") != audio_id
        or not isinstance(stored.get("created_at"), str)
        or not stored["created_at"]
    ):
        logger.error("Transcript registration returned invalid metadata.")
        raise APIError(502, "transcript_save_failed")
    return _serialize_result(transcript_id, audio_id, recognition, threshold)


def _transcription_failure(error: Exception) -> APIError:
    if isinstance(error, InvalidSpeechAudio):
        return APIError(422, "invalid_audio")
    if isinstance(error, SpeechAudioTooLong):
        return APIError(413, "sarvam_audio_too_long")
    if isinstance(error, SpeechProviderNotConfigured):
        return APIError(503, "speech_provider_not_configured")
    if isinstance(error, SpeechProviderInvalidResponse):
        return APIError(502, "speech_provider_invalid_response")
    if isinstance(error, SpeechProviderUnavailable):
        return APIError(503, "speech_provider_unavailable")
    if isinstance(error, NoRecognizableSpeech):
        return APIError(422, "no_recognizable_speech")
    return APIError(503, "speech_engine_unavailable")


@router.post("/speech/transcribe")
async def transcribe_speech(request: FastAPIRequest) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    gateway = _get_gateway_for_route("speech_database_unavailable", 503)
    await _recording_user_id(gateway, token)
    audio_id, language_hint = _validate_speech_request(
        await _read_speech_object(request)
    )
    await run_in_threadpool(
        enforce_engine03_rate_limit, gateway, token, "speech_transcribe"
    )
    threshold = _confidence_threshold()
    audio, content_type = await run_in_threadpool(
        fetch_engine02_audio, audio_id, token
    )
    try:
        transcriber = get_transcriber()
        recognition = await run_in_threadpool(
            transcriber.transcribe, audio, language_hint, content_type
        )
    except (
        InvalidSpeechAudio,
        NoRecognizableSpeech,
        SpeechRuntimeUnavailable,
        SpeechProviderNotConfigured,
        SpeechProviderUnavailable,
        SpeechProviderInvalidResponse,
        SpeechAudioTooLong,
    ) as error:
        if isinstance(error, (SpeechRuntimeUnavailable, SpeechProviderUnavailable)):
            logger.exception("Speech transcription failed.")
        raise _transcription_failure(error) from None

    result = await _save_transcript(
        gateway, token, audio_id, recognition, threshold, reprocess_of=None
    )
    return JSONResponse(result, status_code=201, headers={"Cache-Control": "no-store"})


@router.get("/speech/{transcript_id}")
async def get_transcript(
    transcript_id: str, request: FastAPIRequest
) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    if _UUID_PATTERN.fullmatch(transcript_id) is None:
        raise APIError(400, "invalid_transcript_id")
    gateway = _get_gateway_for_route("speech_database_unavailable", 503)
    user_id = await _recording_user_id(gateway, token)
    try:
        rows = await run_in_threadpool(
            gateway.select,
            "transcripts",
            token,
            {
                "select": (
                    "id,user_id,audio_id,original_text,normalised_text,detected_language,"
                    "language_confidence,overall_confidence,low_confidence,"
                    "confidence_threshold,model_name,model_version,created_at"
                ),
                "id": f"eq.{transcript_id}",
                "user_id": f"eq.{user_id}",
                "limit": "1",
            },
        )
        if not rows:
            raise APIError(404, "transcript_not_found")
        segment_rows = await run_in_threadpool(
            gateway.select,
            "transcript_segments",
            token,
            {
                "select": "segment_index,start_ms,end_ms,text,confidence",
                "transcript_id": f"eq.{transcript_id}",
                "order": "segment_index.asc",
            },
        )
    except SupabaseError:
        logger.exception("Speech transcript lookup failed.")
        raise APIError(502, "transcript_lookup_failed") from None
    result = _serialize_stored_transcript(rows[0], segment_rows, user_id)
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@router.post("/speech/{transcript_id}/reprocess")
async def reprocess_transcript(
    transcript_id: str, request: FastAPIRequest
) -> JSONResponse:
    token = _get_bearer_token(request)
    if token is None:
        raise APIError(401, "unauthenticated")
    if _UUID_PATTERN.fullmatch(transcript_id) is None:
        raise APIError(400, "invalid_transcript_id")
    gateway = _get_gateway_for_route("speech_database_unavailable", 503)
    user_id = await _recording_user_id(gateway, token)
    language_override = _validate_reprocess_request(
        await _read_speech_object(request)
    )
    threshold = _confidence_threshold()
    try:
        rows = await run_in_threadpool(
            gateway.select,
            "transcripts",
            token,
            {
                "select": "id,audio_id,user_id",
                "id": f"eq.{transcript_id}",
                "user_id": f"eq.{user_id}",
                "limit": "1",
            },
        )
    except SupabaseError:
        logger.exception("Speech transcript lookup for reprocessing failed.")
        raise APIError(502, "transcript_lookup_failed") from None
    if not rows:
        raise APIError(404, "transcript_not_found")
    audio_id = rows[0].get("audio_id")
    if not isinstance(audio_id, str) or _UUID_PATTERN.fullmatch(audio_id) is None:
        logger.error("Transcript metadata contains an invalid audio ID.")
        raise APIError(502, "transcript_lookup_failed")
    await run_in_threadpool(
        enforce_engine03_rate_limit, gateway, token, "speech_transcribe"
    )
    audio, content_type = await run_in_threadpool(
        fetch_engine02_audio, audio_id, token
    )
    try:
        transcriber = get_transcriber()
        recognition = await run_in_threadpool(
            transcriber.transcribe, audio, language_override, content_type
        )
    except (
        InvalidSpeechAudio,
        NoRecognizableSpeech,
        SpeechRuntimeUnavailable,
        SpeechProviderNotConfigured,
        SpeechProviderUnavailable,
        SpeechProviderInvalidResponse,
        SpeechAudioTooLong,
    ) as error:
        if isinstance(error, (SpeechRuntimeUnavailable, SpeechProviderUnavailable)):
            logger.exception("Speech transcription reprocessing failed.")
        raise _transcription_failure(error) from None
    result = await _save_transcript(
        gateway,
        token,
        audio_id,
        recognition,
        threshold,
        reprocess_of=transcript_id,
    )
    return JSONResponse(result, status_code=201, headers={"Cache-Control": "no-store"})


def _serialize_stored_transcript(
    row: dict[str, Any], segment_rows: list[dict[str, Any]], user_id: str
) -> dict[str, Any]:
    transcript_id = row.get("id")
    audio_id = row.get("audio_id")
    original = row.get("original_text")
    normalised = row.get("normalised_text")
    detected_language = row.get("detected_language")
    model_name = row.get("model_name")
    model_version = row.get("model_version")
    if (
        not isinstance(transcript_id, str)
        or _UUID_PATTERN.fullmatch(transcript_id) is None
        or not isinstance(audio_id, str)
        or _UUID_PATTERN.fullmatch(audio_id) is None
        or row.get("user_id") != user_id
        or not isinstance(original, str)
        or not original.strip()
        or not isinstance(normalised, str)
        or not normalised.strip()
        or not isinstance(detected_language, str)
        or not detected_language
        or not _is_optional_confidence(row.get("language_confidence"))
        or not _is_optional_confidence(row.get("overall_confidence"))
        or (
            row.get("low_confidence") is not None
            and type(row.get("low_confidence")) is not bool
        )
        or not _is_confidence(row.get("confidence_threshold"))
        or not isinstance(model_name, str)
        or not model_name
        or not isinstance(model_version, str)
        or not model_version
        or not isinstance(row.get("created_at"), str)
        or not row["created_at"]
    ):
        raise APIError(502, "transcript_lookup_failed")

    segments: list[dict[str, Any]] = []
    cursor_ms = 0
    for segment in segment_rows:
        start_ms = segment.get("start_ms")
        end_ms = segment.get("end_ms")
        text = segment.get("text")
        confidence = segment.get("confidence")
        if (
            not isinstance(start_ms, int)
            or isinstance(start_ms, bool)
            or not isinstance(end_ms, int)
            or isinstance(end_ms, bool)
            or start_ms != cursor_ms
            or end_ms <= start_ms
            or not isinstance(text, str)
            or not _is_optional_confidence(confidence)
        ):
            raise APIError(502, "transcript_lookup_failed")
        segments.append(
            {
                "start": round(start_ms / 1000, 3),
                "end": round(end_ms / 1000, 3),
                "text": text,
                "confidence": confidence,
            }
        )
        cursor_ms = end_ms
    if not segments:
        raise APIError(502, "transcript_lookup_failed")
    return {
        "transcript_id": transcript_id,
        "audio_id": audio_id,
        "original_transcript": original,
        "normalised_transcript": normalised,
        "detected_language": detected_language,
        "language_confidence": row["language_confidence"],
        "segments": segments,
        "overall_confidence": row["overall_confidence"],
        "low_confidence": row["low_confidence"],
        "model_name": model_name,
        "model_version": model_version,
        "created_at": row["created_at"],
    }

SARVAM_LANGUAGE_CODES = frozenset(
    {
        "en-IN",
        "ta-IN",
        "hi-IN",
        "te-IN",
        "ml-IN",
        "kn-IN",
        "bn-IN",
        "mr-IN",
        "gu-IN",
        "pa-IN",
        "od-IN",
        "as-IN",
        "ur-IN",
        "ne-IN",
        "kok-IN",
        "ks-IN",
        "sd-IN",
        "sa-IN",
        "sat-IN",
        "mni-IN",
        "brx-IN",
        "mai-IN",
        "doi-IN",
    }
)
SARVAM_LANGUAGE_NAMES = {
    "en-IN": "English",
    "ta-IN": "Tamil",
    "hi-IN": "Hindi",
    "te-IN": "Telugu",
    "ml-IN": "Malayalam",
    "kn-IN": "Kannada",
    "bn-IN": "Bengali",
    "mr-IN": "Marathi",
    "gu-IN": "Gujarati",
    "pa-IN": "Punjabi",
    "od-IN": "Odia",
    "as-IN": "Assamese",
    "ur-IN": "Urdu",
    "ne-IN": "Nepali",
    "kok-IN": "Konkani",
    "ks-IN": "Kashmiri",
    "sd-IN": "Sindhi",
    "sa-IN": "Sanskrit",
    "sat-IN": "Santali",
    "mni-IN": "Manipuri",
    "brx-IN": "Bodo",
    "mai-IN": "Maithili",
    "doi-IN": "Dogri",
}

LANGUAGE_CODE_ALIASES = {
    "en": "en-IN",
    "hi": "hi-IN",
    "ta": "ta-IN",
}
_CANONICAL_CODES = {code.lower(): code for code in SARVAM_LANGUAGE_CODES}


def canonical_language_code(value: str) -> str | None:
    normalized = value.lower()
    return LANGUAGE_CODE_ALIASES.get(
        normalized, _CANONICAL_CODES.get(normalized)
    )

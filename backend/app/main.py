from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.api import api_error_response, router
from app.errors import APIError
from app.speech import router as speech_router
from app.structuring import router as structuring_router
from app.solutions import router as solutions_router
from app.solution_discovery import router as solution_discovery_router
from app.translation import router as translation_router

app = FastAPI(title="WhisperFlow Backend", version="1.0.0")
app.include_router(router, prefix="/v1", tags=["application"])
app.include_router(speech_router, prefix="/v1", tags=["engine-03-speech"])
app.include_router(structuring_router, prefix="/v1", tags=["problem-structuring"])
app.include_router(translation_router, prefix="/v1", tags=["translation"])
app.include_router(solutions_router, prefix="/v1", tags=["report-solutions"])
app.include_router(
    solution_discovery_router,
    prefix="/v1",
    tags=["internal-solution-discovery"],
)


@app.exception_handler(APIError)
async def handle_api_error(_request: Request, error: APIError) -> JSONResponse:
    return api_error_response(error)


@app.get("/health", tags=["health"])
def health_check() -> dict[str, str]:
    return {"status": "ok"}

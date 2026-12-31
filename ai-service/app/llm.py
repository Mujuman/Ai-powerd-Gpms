import logging
import os
import time

import requests
from fastapi import HTTPException

logger = logging.getLogger("ai_service.llm")

DEFAULT_OLLAMA_URL = "http://localhost:11434"
DEFAULT_OLLAMA_MODEL = "llama3.2"
CONNECT_TIMEOUT_SECONDS = 5
READ_TIMEOUT_SECONDS = 120
MAX_ATTEMPTS = 2  # initial attempt + 1 retry

_session: requests.Session | None = None


def get_session() -> requests.Session:
    global _session
    if _session is None:
        _session = requests.Session()
        _session.headers.update({"ngrok-skip-browser-warning": "true"})
    return _session


def get_ollama_config() -> tuple[str, str]:
    base_url = os.getenv("OLLAMA_URL", DEFAULT_OLLAMA_URL).strip().rstrip("/") or DEFAULT_OLLAMA_URL
    model = os.getenv("OLLAMA_MODEL", DEFAULT_OLLAMA_MODEL).strip() or DEFAULT_OLLAMA_MODEL
    return base_url, model


def ask(prompt: str, max_tokens: int = 512, temperature: float = 0.2) -> tuple[str, str]:
    """Send a generation request to Ollama and return (response_text, model_name)."""
    base_url, model_name = get_ollama_config()
    endpoint = f"{base_url}/api/generate"
    payload = {
        "model": model_name,
        "prompt": prompt,
        "stream": False,
        "keep_alive": "30m",
        "options": {
            "num_ctx": 8192,
            "num_predict": max_tokens,
            "temperature": temperature,
        },
    }
    session = get_session()
    started = time.perf_counter()
    last_error: Exception | None = None

    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            response = session.post(
                endpoint,
                json=payload,
                headers={"ngrok-skip-browser-warning": "true"},
                timeout=(CONNECT_TIMEOUT_SECONDS, READ_TIMEOUT_SECONDS),
            )
            if response.status_code >= 500 and attempt < MAX_ATTEMPTS:
                logger.warning("Ollama returned HTTP %s on attempt %d; retrying", response.status_code, attempt)
                continue
            if response.status_code >= 400:
                detail = f"Ollama request failed with status {response.status_code}"
                try:
                    error_body = response.json()
                    if isinstance(error_body, dict) and error_body.get("error"):
                        detail = f"Ollama error: {error_body['error']}"
                except ValueError:
                    pass
                raise HTTPException(status_code=503, detail=detail)

            try:
                body = response.json()
            except ValueError as error:
                raise HTTPException(status_code=503, detail="Ollama returned an invalid JSON response") from error

            text = body.get("response") if isinstance(body, dict) else None
            if not isinstance(text, str) or not text.strip():
                raise HTTPException(status_code=503, detail="Ollama returned an empty response")

            elapsed_ms = (time.perf_counter() - started) * 1000
            logger.info("llm step completed model=%s duration_ms=%.1f", model_name, elapsed_ms)
            return text.strip(), model_name
        except HTTPException:
            raise
        except requests.Timeout as error:
            last_error = error
            logger.warning("Ollama request timed out on attempt %d", attempt)
        except requests.RequestException as error:
            last_error = error
            logger.warning("Ollama request failed on attempt %d: %s", attempt, error.__class__.__name__)

    if isinstance(last_error, requests.Timeout):
        raise HTTPException(
            status_code=503,
            detail=f"Ollama model '{model_name}' timed out; verify Ollama is running and loaded",
        ) from last_error
    raise HTTPException(
        status_code=503,
        detail=f"Ollama language service is unavailable for model '{model_name}'; ensure Ollama is running",
    ) from last_error


def is_ollama_reachable() -> bool:
    base_url, _ = get_ollama_config()
    session = get_session()
    try:
        response = session.get(
            f"{base_url}/api/tags",
            headers={"ngrok-skip-browser-warning": "true"},
            timeout=(2, 3),
        )
        return response.status_code < 500
    except requests.RequestException:
        return False

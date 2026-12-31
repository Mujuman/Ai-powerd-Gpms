import os
from app.main import app


def _configured_port() -> int:
    url = os.getenv("AI_SERVICE_URL", "")
    if ":" in url:
        tail = url.rstrip("/").rsplit(":", 1)[-1]
        if tail.isdigit():
            return int(tail)
    return int(os.getenv("AI_SERVICE_PORT", "8000"))


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app.main:app", host="127.0.0.1", port=_configured_port(), reload=True)

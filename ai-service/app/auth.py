import hmac
import os

from fastapi import Header, HTTPException


def verify_service_token(
    service_token: str | None = Header(default=None, alias="X-AI-Service-Token"),
) -> str:
    expected_token = os.getenv("AI_SERVICE_TOKEN")
    if not expected_token:
        raise HTTPException(
            status_code=503,
            detail="AI service authentication is not configured",
        )
    if not service_token or not hmac.compare_digest(service_token, expected_token):
        raise HTTPException(
            status_code=401,
            detail="Invalid internal service token",
        )
    return service_token

import base64
import io
import logging
import re
from pathlib import Path

from fastapi import HTTPException
from pydantic import BaseModel, Field, model_validator

logger = logging.getLogger("ai_service.grammar")

MAX_GRAMMAR_CHARS = 35000


class JavaRuntimeMissingError(RuntimeError):
    """Raised when LanguageTool cannot start because Java is unavailable."""


class GrammarCheckRequest(BaseModel):
    file_path: str | None = Field(default=None, alias="filePath", max_length=1000)
    filename: str | None = Field(default=None, max_length=255)
    content_base64: str | None = Field(default=None, alias="contentBase64")
    text: str | None = Field(default=None, max_length=500_000)
    language: str = Field(default="en-US", max_length=16)

    model_config = {"populate_by_name": True}

    @model_validator(mode="after")
    def validate_source(self):
        if not self.file_path and not self.content_base64 and not self.text:
            raise ValueError("Provide filePath, contentBase64, or text for grammar checking")
        return self


def _load_bytes(request: GrammarCheckRequest) -> tuple[str, bytes]:
    if request.content_base64 is not None:
        return (request.filename or "document.txt"), base64.b64decode(request.content_base64)
    path = Path(request.file_path or "")
    if not path.is_file():
        raise FileNotFoundError(f"Document file not found: {path}")
    return path.name, path.read_bytes()


def _extract_located_segments(filename: str, raw_bytes: bytes) -> list[dict]:
    ext = Path(filename).suffix.lower()
    if ext == ".pdf":
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(raw_bytes))
        segments = []
        for idx, page in enumerate(reader.pages, start=1):
            text = (page.extract_text() or "").strip()
            if text:
                segments.append({"location": f"Page {idx}", "text": text})
        return segments

    if ext == ".docx":
        from docx import Document

        doc = Document(io.BytesIO(raw_bytes))
        segments = []
        current_section = "Document Body"
        buffer: list[str] = []

        def flush():
            if buffer:
                segments.append({"location": f"Section: {current_section}", "text": "\n".join(buffer)})
                buffer.clear()

        for para in doc.paragraphs:
            text = re.sub(r"\s+", " ", para.text).strip()
            if not text:
                continue
            style_name = para.style.name if para.style else ""
            if re.match(r"^(Heading\s*\d+|Title|Subtitle)", style_name, flags=re.IGNORECASE):
                flush()
                current_section = text[:120]
            else:
                buffer.append(text)
        flush()
        return segments

    decoded = raw_bytes.decode("utf-8", errors="replace").strip()
    return [{"location": "Document", "text": decoded}] if decoded else []


def _sentence_for_offset(text: str, offset: int, length: int) -> str:
    start = max(0, text.rfind(".", 0, offset) + 1)
    newline_start = text.rfind("\n", 0, offset) + 1
    start = max(start, newline_start)
    end_dot = text.find(".", offset + length)
    end_nl = text.find("\n", offset + length)
    candidates = [pos for pos in (end_dot, end_nl) if pos != -1]
    end = min(candidates) + 1 if candidates else len(text)
    snippet = re.sub(r"\s+", " ", text[start:end]).strip()
    return snippet[:320] if snippet else text[max(0, offset - 40):offset + length + 40].strip()


def check_grammar(request: GrammarCheckRequest) -> dict:
    if request.text and request.text.strip():
        segments = [{"location": "Provided text", "text": request.text.strip()}]
    else:
        filename, raw_bytes = _load_bytes(request)
        segments = _extract_located_segments(filename, raw_bytes)

    if not segments:
        raise ValueError("No readable English text was found in the document")

    try:
        import language_tool_python

        tool = language_tool_python.LanguageTool(request.language)
    except Exception as error:
        logger.warning("LanguageTool could not initialize: %s", error)
        raise JavaRuntimeMissingError(
            "LanguageTool grammar engine could not start because Java (JRE 17+) is missing or unreachable on the AI service host. Install Java and restart the AI service.",
        ) from error

    issues: list[dict] = []
    checked_chars = 0
    try:
        for segment in segments:
            if checked_chars >= MAX_GRAMMAR_CHARS:
                break
            chunk = segment["text"][:MAX_GRAMMAR_CHARS - checked_chars]
            checked_chars += len(chunk)
            matches = tool.check(chunk)
            for match in matches:
                sentence = _sentence_for_offset(chunk, match.offset, match.errorLength)
                issues.append({
                    "ruleId": match.ruleId,
                    "rule": getattr(match, "category", None) or match.ruleId,
                    "message": match.message,
                    "sentence": sentence,
                    "context": match.context,
                    "suggestions": list(match.replacements[:5]),
                    "location": segment["location"],
                })
                if len(issues) >= 200:
                    break
            if len(issues) >= 200:
                break
    finally:
        try:
            tool.close()
        except Exception:
            pass

    return {
        "engine": "language_tool_python",
        "language": request.language,
        "advisoryOnly": True,
        "checkedCharacters": checked_chars,
        "issueCount": len(issues),
        "issues": issues,
        "notice": "Grammar suggestions are advisory only and never automatically edit the document.",
    }


def check_grammar_http(request: GrammarCheckRequest) -> dict:
    try:
        return check_grammar(request)
    except JavaRuntimeMissingError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error

import logging
import re

from pydantic import BaseModel, Field

from app.summarizer import SummarizeRequest, read_document_text

logger = logging.getLogger("ai_service.grammar")


class GrammarCheckRequest(BaseModel):
    file_path: str | None = Field(default=None, alias="filePath", max_length=1000)
    filename: str | None = Field(default=None, max_length=255)
    content_base64: str | None = Field(default=None, alias="contentBase64")
    text: str | None = Field(default=None, max_length=500_000)
    language: str = Field(default="en-US", max_length=16)

    model_config = {"populate_by_name": True}


def _heuristic_grammar_checks(text: str) -> list[dict]:
    issues: list[dict] = []
    if re.search(r"\b(\w+)\s+\1\b", text, flags=re.IGNORECASE):
        for match in list(re.finditer(r"\b(\w+)\s+\1\b", text, flags=re.IGNORECASE))[:10]:
            issues.append({
                "ruleId": "REPEATED_WORD",
                "message": f'Repeated word "{match.group(1)}"',
                "context": text[max(0, match.start() - 25):match.end() + 25],
                "replacements": [match.group(1)],
            })
    for match in list(re.finditer(r"\s{2,}", text))[:10]:
        issues.append({
            "ruleId": "WHITESPACE_RULE",
            "message": "Multiple consecutive spaces found",
            "context": text[max(0, match.start() - 20):match.end() + 20],
            "replacements": [" "],
        })
    return issues


def check_grammar(request: GrammarCheckRequest) -> dict:
    if request.text and request.text.strip():
        text = request.text.strip()
    else:
        text, _, _ = read_document_text(
            SummarizeRequest(
                filePath=request.file_path,
                filename=request.filename,
                contentBase64=request.content_base64,
                text=request.text,
            )
        )

    sample = text[:20000]
    try:
        import language_tool_python

        tool = language_tool_python.LanguageTool(request.language)
        try:
            matches = tool.check(sample)
        finally:
            tool.close()
        issues = [
            {
                "ruleId": match.ruleId,
                "message": match.message,
                "context": match.context,
                "replacements": list(match.replacements[:5]),
            }
            for match in matches[:50]
        ]
        return {
            "engine": "language_tool_python",
            "checkedCharacters": len(sample),
            "issueCount": len(matches),
            "issues": issues,
            "notice": "Grammar suggestions are advisory.",
        }
    except Exception as error:
        logger.info("LanguageTool unavailable (%s); returning heuristic grammar baseline", error)
        issues = _heuristic_grammar_checks(sample)
        return {
            "engine": "heuristic-grammar-baseline",
            "checkedCharacters": len(sample),
            "issueCount": len(issues),
            "issues": issues,
            "notice": "LanguageTool Java runtime was unavailable; basic spacing and repeated-word checks were performed.",
        }

import base64
import io
import json
import logging
import re
import time
from pathlib import Path

import numpy as np
from pydantic import BaseModel, Field, model_validator

from app.embeddings import encode_texts
from app.llm import ask

logger = logging.getLogger("ai_service.templates")

DEFAULT_HEADING_THRESHOLD = 0.60

REQUIRED_ELEMENT_PATTERNS: list[tuple[str, str, list[str]]] = [
    ("cover_page", "Cover Page", [r"\bwerabe\s+university\b", r"\bbachelor\s+of\b", r"\bsenior\s+project\b", r"\bgraduation\s+project\b", r"\bsubmitted\s+by\b"]),
    ("declaration", "Declaration", [r"\bdeclaration\b", r"\bhereby\s+declare\b", r"\boriginal\s+work\b"]),
    ("approval_page", "Approval Page", [r"\bapproval\s+(?:sheet|page)\b", r"\bapproved\s+by\b", r"\bboard\s+of\s+examiners\b", r"\badvisor\s+signature\b"]),
    ("abstract", "Abstract", [r"\babstract\b", r"\bexecutive\s+summary\b"]),
    ("table_of_contents", "Table of Contents", [r"\btable\s+of\s+contents\b", r"^\s*contents\s*$"]),
    ("list_of_figures", "List of Figures", [r"\blist\s+of\s+figures\b"]),
    ("list_of_tables", "List of Tables", [r"\blist\s+of\s+tables\b"]),
    ("references", "References", [r"\breferences\b", r"\bbibliography\b"]),
    ("appendices", "Appendices", [r"\bappendi(?:x|ces)\b"]),
    ("page_numbers", "Page Numbers", []),
]

PAPER_SIZES = [
    ("A4", 8.27, 11.69),
    ("Letter", 8.5, 11.0),
    ("Legal", 8.5, 14.0),
]


class ExtractProfileRequest(BaseModel):
    file_path: str | None = Field(default=None, alias="filePath", max_length=1000)
    filename: str = Field(min_length=1, max_length=255)
    content_base64: str | None = Field(default=None, alias="contentBase64")
    document_category: str = Field(default="proposal", alias="documentCategory", max_length=64)

    model_config = {"populate_by_name": True}

    @model_validator(mode="after")
    def validate_source(self):
        if not self.file_path and not self.content_base64:
            raise ValueError("Provide filePath or contentBase64")
        return self


class TemplateCheckRequest(BaseModel):
    file_path: str | None = Field(default=None, alias="filePath", max_length=1000)
    filename: str = Field(min_length=1, max_length=255)
    content_base64: str | None = Field(default=None, alias="contentBase64")
    confirmed_profile: dict = Field(alias="confirmedProfile")
    heading_threshold: float = Field(default=DEFAULT_HEADING_THRESHOLD, alias="headingThreshold", ge=0.2, le=0.95)
    include_ai_explanations: bool = Field(default=True, alias="includeAiExplanations")

    model_config = {"populate_by_name": True}

    @model_validator(mode="after")
    def validate_source(self):
        if not self.file_path and not self.content_base64:
            raise ValueError("Provide filePath or contentBase64")
        return self


def _load_bytes(file_path: str | None, content_base64: str | None) -> bytes:
    if content_base64 is not None:
        return base64.b64decode(content_base64)
    path = Path(file_path or "")
    if not path.is_file():
        raise FileNotFoundError(f"File not found: {path}")
    return path.read_bytes()


def _identify_paper_size(width_in: float | None, height_in: float | None) -> str | None:
    if not width_in or not height_in:
        return None
    for label, w, h in PAPER_SIZES:
        if abs(width_in - w) <= 0.25 and abs(height_in - h) <= 0.25:
            return label
    return f'{round(width_in, 2)}" x {round(height_in, 2)}"'


def _parse_heading_numbering(text: str) -> tuple[str | None, int | None, str]:
    clean = re.sub(r"\s+", " ", text).strip()
    m = re.match(r"^(\d+(?:\.\d+)*)[.)]?\s+(.+)$", clean)
    if m:
        numbering = m.group(1)
        level = min(4, numbering.count(".") + 1)
        return numbering, level, m.group(2).strip()
    m_chap = re.match(r"^(chapter\s+(?:\d+|[ivxlcdm]+))[:.\s-]*(.+)$", clean, flags=re.IGNORECASE)
    if m_chap:
        return m_chap.group(1), 1, clean
    m_roman = re.match(r"^([IVXLCDM]+)[.)]\s+(.+)$", clean)
    if m_roman:
        return m_roman.group(1), 1, m_roman.group(2).strip()
    return None, None, clean


def _confidence_band(score: float) -> str:
    if score >= 0.8:
        return "high"
    if score >= 0.55:
        return "medium"
    return "low"


def _extract_limits_from_text(full_text: str, observed_pages: int | None, observed_words: int) -> dict:
    min_pages = None
    max_pages = None
    min_words = None
    max_words = None
    evidence: list[str] = []

    for m in re.finditer(r"(?:at\s+least|minimum(?:\s+of)?)\s+(\d{1,4})\s+pages?", full_text, flags=re.IGNORECASE):
        min_pages = int(m.group(1))
        evidence.append(m.group(0))
    for m in re.finditer(r"(?:maximum(?:\s+of)?|at\s+most|not\s+exceed(?:ing)?|up\s+to)\s+(\d{1,4})\s+pages?", full_text, flags=re.IGNORECASE):
        max_pages = int(m.group(1))
        evidence.append(m.group(0))
    for m in re.finditer(r"(\d{1,3})\s*[-–to]+\s*(\d{1,4})\s+pages?", full_text, flags=re.IGNORECASE):
        lo, hi = int(m.group(1)), int(m.group(2))
        if lo < hi:
            min_pages = min_pages or lo
            max_pages = max_pages or hi
            evidence.append(m.group(0))

    for m in re.finditer(r"(?:at\s+least|minimum(?:\s+of)?)\s+(\d{2,6})\s+words?", full_text, flags=re.IGNORECASE):
        min_words = int(m.group(1))
        evidence.append(m.group(0))
    for m in re.finditer(r"(?:maximum(?:\s+of)?|at\s+most|not\s+exceed(?:ing)?|up\s+to)\s+(\d{2,6})\s+words?", full_text, flags=re.IGNORECASE):
        max_words = int(m.group(1))
        evidence.append(m.group(0))

    has_stated_limits = any(v is not None for v in (min_pages, max_pages, min_words, max_words))
    conf_score = 0.8 if has_stated_limits else 0.0
    return {
        "statedMinPages": min_pages,
        "statedMaxPages": max_pages,
        "statedMinWords": min_words,
        "statedMaxWords": max_words,
        "observedPages": observed_pages,
        "observedWords": observed_words,
        "evidence": evidence[:6],
        "confidence": _confidence_band(conf_score) if has_stated_limits else "low",
        "confidenceScore": conf_score,
    }


def _detect_required_elements(
    segments: list[dict],
    has_page_numbers: bool,
    page_num_confidence: float,
    source_is_docx: bool,
) -> list[dict]:
    elements: list[dict] = []
    for key, label, patterns in REQUIRED_ELEMENT_PATTERNS:
        if key == "page_numbers":
            elements.append({
                "key": key,
                "label": label,
                "present": has_page_numbers,
                "required": has_page_numbers,
                "evidence": "Footer/header page number field or numeric footer detected" if has_page_numbers else "Not detected",
                "location": "Header/Footer" if has_page_numbers else None,
                "confidence": _confidence_band(page_num_confidence),
                "confidenceScore": round(page_num_confidence, 2),
            })
            continue

        matched_location = None
        matched_snippet = None
        for seg in segments:
            text = seg["text"]
            for pat in patterns:
                flags = re.IGNORECASE | re.MULTILINE
                if re.search(pat, text, flags=flags):
                    matched_location = seg["location"]
                    matched_snippet = text[:120]
                    break
            if matched_location:
                break

        base_conf = 0.9 if source_is_docx else 0.72
        conf = base_conf if matched_location else (0.75 if source_is_docx else 0.5)
        elements.append({
            "key": key,
            "label": label,
            "present": matched_location is not None,
            "required": matched_location is not None,
            "evidence": matched_snippet if matched_location else "Not detected in template",
            "location": matched_location,
            "confidence": _confidence_band(conf),
            "confidenceScore": round(conf, 2),
        })
    return elements


def _extract_docx_profile(raw_bytes: bytes) -> dict:
    from collections import Counter
    from docx import Document
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml.ns import qn

    doc = Document(io.BytesIO(raw_bytes))
    headings: list[dict] = []
    segments: list[dict] = []
    font_counter: Counter[str] = Counter()
    size_counter: Counter[float] = Counter()
    spacing_counter: Counter[float] = Counter()
    align_counter: Counter[str] = Counter()
    word_count = 0

    align_names = {
        WD_ALIGN_PARAGRAPH.LEFT: "left",
        WD_ALIGN_PARAGRAPH.CENTER: "center",
        WD_ALIGN_PARAGRAPH.RIGHT: "right",
        WD_ALIGN_PARAGRAPH.JUSTIFY: "justify",
    }

    current_section = "Front matter"
    order = 0

    normal_style = doc.styles["Normal"] if "Normal" in doc.styles else None
    normal_font = normal_style.font.name if normal_style and normal_style.font else None
    normal_size = float(normal_style.font.size.pt) if normal_style and normal_style.font and normal_style.font.size else None

    for para in doc.paragraphs:
        text = re.sub(r"\s+", " ", para.text).strip()
        if not text:
            continue
        word_count += len(text.split())

        style_name = para.style.name if para.style else ""
        is_heading_style = bool(re.match(r"^(Heading\s*(\d+)|Title|Subtitle)", style_name, flags=re.IGNORECASE))
        numbering, inferred_level, clean_title = _parse_heading_numbering(text)

        if is_heading_style or (numbering and len(text) <= 120):
            order += 1
            level = inferred_level or 1
            style_lvl = re.search(r"Heading\s*(\d+)", style_name, flags=re.IGNORECASE)
            if style_lvl:
                level = int(style_lvl.group(1))
            current_section = text[:160]
            headings.append({
                "order": order,
                "text": text[:180],
                "cleanTitle": clean_title[:160],
                "level": level,
                "numbering": numbering,
                "confidence": "high" if is_heading_style else "medium",
                "confidenceScore": 0.95 if is_heading_style else 0.72,
            })

        segments.append({"text": text, "location": f"Section: {current_section}"})

        if not is_heading_style:
            if para.alignment in align_names:
                align_counter[align_names[para.alignment]] += 1
            ls = para.paragraph_format.line_spacing
            if isinstance(ls, (int, float)) and 0.8 <= float(ls) <= 3.5:
                spacing_counter[round(float(ls), 2)] += 1
            for run in para.runs:
                if run.font.name:
                    font_counter[run.font.name] += 1
                elif normal_font:
                    font_counter[normal_font] += 1
                if run.font.size:
                    size_counter[round(float(run.font.size.pt), 1)] += 1
                elif normal_size:
                    size_counter[round(normal_size, 1)] += 1

    for table in doc.tables:
        for row in table.rows:
            row_text = " | ".join(re.sub(r"\s+", " ", c.text).strip() for c in row.cells if c.text.strip())
            if row_text:
                word_count += len(row_text.split())
                segments.append({"text": row_text, "location": "Table"})

    # Section / page geometry + headers & footers
    section = doc.sections[0] if doc.sections else None
    margins = None
    paper_size = None
    has_header = False
    has_footer = False
    has_page_numbers = False

    if section is not None:
        top_in = round(float(section.top_margin.inches), 2) if section.top_margin else None
        bottom_in = round(float(section.bottom_margin.inches), 2) if section.bottom_margin else None
        left_in = round(float(section.left_margin.inches), 2) if section.left_margin else None
        right_in = round(float(section.right_margin.inches), 2) if section.right_margin else None
        margins = {"top": top_in, "bottom": bottom_in, "left": left_in, "right": right_in}
        width_in = float(section.page_width.inches) if section.page_width else None
        height_in = float(section.page_height.inches) if section.page_height else None
        paper_size = _identify_paper_size(width_in, height_in)

        for sec in doc.sections:
            header_text = " ".join(p.text.strip() for p in sec.header.paragraphs if p.text.strip())
            footer_text = " ".join(p.text.strip() for p in sec.footer.paragraphs if p.text.strip())
            if header_text:
                has_header = True
            if footer_text:
                has_footer = True
            for hf in (sec.header, sec.footer):
                xml_str = hf._element.xml
                if "PAGE" in xml_str or qn("w:pgNum") in xml_str or "pgNum" in xml_str:
                    has_page_numbers = True

    dominant_font = font_counter.most_common(1)[0][0] if font_counter else normal_font
    dominant_size = size_counter.most_common(1)[0][0] if size_counter else normal_size
    dominant_spacing = spacing_counter.most_common(1)[0][0] if spacing_counter else None
    dominant_alignment = align_counter.most_common(1)[0][0] if align_counter else None

    full_text = "\n".join(seg["text"] for seg in segments)
    limits = _extract_limits_from_text(full_text, observed_pages=None, observed_words=word_count)
    required_elements = _detect_required_elements(
        segments,
        has_page_numbers=has_page_numbers,
        page_num_confidence=0.95 if section is not None else 0.5,
        source_is_docx=True,
    )

    formatting_rules = []
    if dominant_font:
        formatting_rules.append({
            "key": "body_font",
            "label": "Body font family",
            "expected": dominant_font,
            "enabled": True,
            "confidence": "high",
            "confidenceScore": 0.92,
        })
    if dominant_size:
        formatting_rules.append({
            "key": "body_font_size_pt",
            "label": "Body font size (pt)",
            "expected": dominant_size,
            "enabled": True,
            "confidence": "high",
            "confidenceScore": 0.92,
        })
    if dominant_spacing:
        formatting_rules.append({
            "key": "line_spacing",
            "label": "Line spacing",
            "expected": dominant_spacing,
            "enabled": True,
            "confidence": "high",
            "confidenceScore": 0.88,
        })
    if margins:
        formatting_rules.append({
            "key": "margins_inches",
            "label": "Page margins (inches)",
            "expected": margins,
            "enabled": True,
            "confidence": "high",
            "confidenceScore": 0.96,
        })
    if paper_size:
        formatting_rules.append({
            "key": "paper_size",
            "label": "Paper size",
            "expected": paper_size,
            "enabled": True,
            "confidence": "high",
            "confidenceScore": 0.96,
        })
    if dominant_alignment:
        formatting_rules.append({
            "key": "body_alignment",
            "label": "Body paragraph alignment",
            "expected": dominant_alignment,
            "enabled": True,
            "confidence": "medium" if len(align_counter) > 1 else "high",
            "confidenceScore": 0.82,
        })
    formatting_rules.append({
        "key": "header_footer",
        "label": "Header / footer presence",
        "expected": {"hasHeader": has_header, "hasFooter": has_footer},
        "enabled": has_header or has_footer,
        "confidence": "high",
        "confidenceScore": 0.9,
    })

    return {
        "sourceFormat": "docx",
        "headings": headings,
        "requiredElements": required_elements,
        "limits": limits,
        "formattingRules": formatting_rules,
        "segments": segments,
    }


def _extract_pdf_profile(raw_bytes: bytes) -> dict:
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(raw_bytes))
    headings: list[dict] = []
    segments: list[dict] = []
    word_count = 0
    footer_numbers = 0

    paper_size = None
    if reader.pages:
        box = reader.pages[0].mediabox
        width_in = float(box.width) / 72.0
        height_in = float(box.height) / 72.0
        paper_size = _identify_paper_size(width_in, height_in)

    order = 0
    for page_idx, page in enumerate(reader.pages, start=1):
        text = page.extract_text() or ""
        lines = [re.sub(r"\s+", " ", line).strip() for line in text.splitlines() if line.strip()]
        if not lines:
            continue
        word_count += sum(len(line.split()) for line in lines)

        if re.match(r"^(?:page\s*)?(?:\d+|[ivxlcdm]+)(?:\s*(?:of|/)\s*\d+)?$", lines[-1], flags=re.IGNORECASE):
            footer_numbers += 1

        for line in lines:
            numbering, inferred_level, clean_title = _parse_heading_numbering(line)
            is_upper_heading = (
                4 <= len(line) <= 70
                and line.isupper()
                and not line.endswith(".")
                and any(ch.isalpha() for ch in line)
            )
            if (numbering and len(line) <= 120) or is_upper_heading:
                order += 1
                headings.append({
                    "order": order,
                    "text": line[:180],
                    "cleanTitle": clean_title[:160],
                    "level": inferred_level or 1,
                    "numbering": numbering,
                    "page": page_idx,
                    "confidence": "medium",
                    "confidenceScore": 0.68,
                })
        segments.append({"text": "\n".join(lines), "location": f"Page {page_idx}"})

    has_page_numbers = footer_numbers >= max(1, len(reader.pages) // 3) and footer_numbers > 0
    full_text = "\n".join(seg["text"] for seg in segments)
    limits = _extract_limits_from_text(full_text, observed_pages=len(reader.pages), observed_words=word_count)
    required_elements = _detect_required_elements(
        segments,
        has_page_numbers=has_page_numbers,
        page_num_confidence=0.42,
        source_is_docx=False,
    )

    formatting_rules = []
    if paper_size:
        formatting_rules.append({
            "key": "paper_size",
            "label": "Paper size (from PDF MediaBox)",
            "expected": paper_size,
            "enabled": True,
            "confidence": "low",
            "confidenceScore": 0.45,
        })

    return {
        "sourceFormat": "pdf",
        "headings": headings,
        "requiredElements": required_elements,
        "limits": limits,
        "formattingRules": formatting_rules,
        "segments": segments,
    }


def extract_template_profile(filename: str, raw_bytes: bytes, document_category: str = "proposal") -> dict:
    started = time.perf_counter()
    ext = Path(filename).suffix.lower()
    if ext == ".docx":
        profile = _extract_docx_profile(raw_bytes)
    elif ext == ".pdf":
        profile = _extract_pdf_profile(raw_bytes)
    else:
        raise ValueError(f"Unsupported template file format: {ext}")

    profile.pop("segments", None)
    profile["documentCategory"] = document_category
    profile["extractionNotice"] = (
        "PDF formatting rules carry low confidence; review and confirm the checklist before activating."
        if ext == ".pdf"
        else "Review the extracted headings, required elements, limits, and DOCX formatting rules before confirming."
    )
    elapsed_ms = (time.perf_counter() - started) * 1000
    logger.info("template extract step ext=%s headings=%d duration_ms=%.1f", ext, len(profile["headings"]), elapsed_ms)
    return profile


def _evaluate_rule_severity(confidence: str) -> str:
    return "warning" if str(confidence).lower() == "low" else "fail"


def check_document_against_profile(
    filename: str,
    raw_bytes: bytes,
    confirmed_profile: dict,
    heading_threshold: float = DEFAULT_HEADING_THRESHOLD,
    include_ai_explanations: bool = True,
) -> dict:
    started = time.perf_counter()
    ext = Path(filename).suffix.lower()
    if ext == ".docx":
        doc_profile = _extract_docx_profile(raw_bytes)
    elif ext == ".pdf":
        doc_profile = _extract_pdf_profile(raw_bytes)
    else:
        raise ValueError(f"Unsupported submission format: {ext}")

    checks: list[dict] = []

    # (a) Deterministic checks: Formatting rules
    doc_fmt_by_key = {rule["key"]: rule for rule in doc_profile.get("formattingRules", [])}
    for expected_rule in confirmed_profile.get("formattingRules", []):
        if not expected_rule.get("enabled", True):
            continue
        key = expected_rule.get("key")
        label = expected_rule.get("label", key)
        expected_val = expected_rule.get("expected")
        rule_conf = expected_rule.get("confidence", "high")
        found_rule = doc_fmt_by_key.get(key)
        found_val = found_rule.get("expected") if found_rule else None
        effective_conf = "low" if (rule_conf == "low" or (found_rule and found_rule.get("confidence") == "low") or ext == ".pdf") else rule_conf

        if found_val is None:
            checks.append({
                "id": f"fmt:{key}",
                "category": "formatting",
                "title": label,
                "status": "warning" if effective_conf == "low" else "warning",
                "expected": expected_val,
                "found": "Not detected in document",
                "location": "Document layout",
                "confidence": effective_conf,
            })
            continue

        matched = False
        if key == "margins_inches" and isinstance(expected_val, dict) and isinstance(found_val, dict):
            matched = all(
                abs(float(expected_val.get(side, 0) or 0) - float(found_val.get(side, 0) or 0)) <= 0.15
                for side in ("top", "bottom", "left", "right")
                if expected_val.get(side) is not None
            )
        elif key in ("body_font_size_pt", "line_spacing") and isinstance(expected_val, (int, float)) and isinstance(found_val, (int, float)):
            matched = abs(float(expected_val) - float(found_val)) <= 0.5
        elif key == "header_footer" and isinstance(expected_val, dict) and isinstance(found_val, dict):
            matched = (
                (not expected_val.get("hasHeader") or bool(found_val.get("hasHeader")))
                and (not expected_val.get("hasFooter") or bool(found_val.get("hasFooter")))
            )
        else:
            matched = str(expected_val).strip().lower() == str(found_val).strip().lower()

        checks.append({
            "id": f"fmt:{key}",
            "category": "formatting",
            "title": label,
            "status": "pass" if matched else _evaluate_rule_severity(effective_conf),
            "expected": expected_val,
            "found": found_val,
            "location": "Document layout",
            "confidence": effective_conf,
        })

    # (a) Deterministic checks: Required elements
    doc_elems = {el["key"]: el for el in doc_profile.get("requiredElements", [])}
    for req_el in confirmed_profile.get("requiredElements", []):
        if not req_el.get("required", False):
            continue
        key = req_el.get("key")
        found_el = doc_elems.get(key)
        present = bool(found_el and found_el.get("present"))
        conf = req_el.get("confidence", "high")
        if ext == ".pdf" and key == "page_numbers":
            conf = "low"
        checks.append({
            "id": f"elem:{key}",
            "category": "required_element",
            "title": req_el.get("label", key),
            "status": "pass" if present else _evaluate_rule_severity(conf),
            "expected": "Present",
            "found": "Present" if present else "Missing",
            "location": (found_el.get("location") if found_el else None) or "Document",
            "confidence": conf,
        })

    # (a) Deterministic checks: Page and word limits
    limits = confirmed_profile.get("limits", {}) or {}
    obs_pages = doc_profile.get("limits", {}).get("observedPages")
    obs_words = doc_profile.get("limits", {}).get("observedWords", 0)
    limit_conf = limits.get("confidence", "high") or "high"
    if limits.get("statedMinWords") is not None:
        min_w = int(limits["statedMinWords"])
        ok = obs_words >= min_w
        checks.append({
            "id": "limit:min_words",
            "category": "limits",
            "title": "Minimum word count",
            "status": "pass" if ok else _evaluate_rule_severity(limit_conf),
            "expected": f">= {min_w} words",
            "found": f"{obs_words} words",
            "location": "Whole document",
            "confidence": limit_conf,
        })
    if limits.get("statedMaxWords") is not None:
        max_w = int(limits["statedMaxWords"])
        ok = obs_words <= max_w
        checks.append({
            "id": "limit:max_words",
            "category": "limits",
            "title": "Maximum word count",
            "status": "pass" if ok else _evaluate_rule_severity(limit_conf),
            "expected": f"<= {max_w} words",
            "found": f"{obs_words} words",
            "location": "Whole document",
            "confidence": limit_conf,
        })
    if obs_pages is not None and limits.get("statedMinPages") is not None:
        min_p = int(limits["statedMinPages"])
        checks.append({
            "id": "limit:min_pages",
            "category": "limits",
            "title": "Minimum page count",
            "status": "pass" if obs_pages >= min_p else _evaluate_rule_severity(limit_conf),
            "expected": f">= {min_p} pages",
            "found": f"{obs_pages} pages",
            "location": "Page count",
            "confidence": limit_conf,
        })
    if obs_pages is not None and limits.get("statedMaxPages") is not None:
        max_p = int(limits["statedMaxPages"])
        checks.append({
            "id": "limit:max_pages",
            "category": "limits",
            "title": "Maximum page count",
            "status": "pass" if obs_pages <= max_p else _evaluate_rule_severity(limit_conf),
            "expected": f"<= {max_p} pages",
            "found": f"{obs_pages} pages",
            "location": "Page count",
            "confidence": limit_conf,
        })

    # (b) Section structure and order using MiniLM semantic matching
    template_headings = [h for h in confirmed_profile.get("headings", []) if h.get("required", True)]
    doc_headings = doc_profile.get("headings", [])
    embedding_model = None

    if template_headings:
        if not doc_headings:
            for th in template_headings:
                conf = th.get("confidence", "medium")
                checks.append({
                    "id": f"heading:{th.get('order', th.get('text'))}",
                    "category": "structure",
                    "title": f"Section: {th.get('text')}",
                    "status": _evaluate_rule_severity(conf),
                    "expected": th.get("text"),
                    "found": "No headings detected in submitted document",
                    "location": "Structure",
                    "confidence": conf,
                })
        else:
            t_texts = [h.get("cleanTitle") or h.get("text") for h in template_headings]
            d_texts = [h.get("cleanTitle") or h.get("text") for h in doc_headings]
            embedding_model, matrix = encode_texts(t_texts + d_texts, use_cache=True)
            t_mat = matrix[:len(t_texts)]
            d_mat = matrix[len(t_texts):]
            sim = np.clip(t_mat @ d_mat.T, -1.0, 1.0)

            last_matched_pos = -1
            for t_idx, th in enumerate(template_headings):
                row_scores = sim[t_idx]
                best_d_idx = int(np.argmax(row_scores))
                best_score = float(row_scores[best_d_idx])
                matched_doc = doc_headings[best_d_idx]
                conf = th.get("confidence", "medium")

                if best_score < heading_threshold:
                    checks.append({
                        "id": f"heading:{th.get('order', t_idx + 1)}",
                        "category": "structure",
                        "title": f"Section: {th.get('text')}",
                        "status": _evaluate_rule_severity(conf),
                        "expected": th.get("text"),
                        "found": f"Not matched (closest \"{matched_doc.get('text')}\" at {best_score:.2f} < {heading_threshold:.2f})",
                        "location": f"Expected order #{th.get('order', t_idx + 1)}",
                        "confidence": conf,
                    })
                elif best_d_idx < last_matched_pos:
                    checks.append({
                        "id": f"heading:{th.get('order', t_idx + 1)}",
                        "category": "structure",
                        "title": f"Section order: {th.get('text')}",
                        "status": "warning",
                        "expected": f"After section #{last_matched_pos + 1}",
                        "found": f"\"{matched_doc.get('text')}\" found earlier at #{best_d_idx + 1} (similarity {best_score:.2f})",
                        "location": f"Page {matched_doc.get('page')}" if matched_doc.get("page") else f"Heading #{best_d_idx + 1}",
                        "confidence": conf,
                    })
                else:
                    last_matched_pos = best_d_idx
                    checks.append({
                        "id": f"heading:{th.get('order', t_idx + 1)}",
                        "category": "structure",
                        "title": f"Section: {th.get('text')}",
                        "status": "pass",
                        "expected": th.get("text"),
                        "found": f"{matched_doc.get('text')} (similarity {best_score:.2f})",
                        "location": f"Page {matched_doc.get('page')}" if matched_doc.get("page") else f"Heading #{best_d_idx + 1}",
                        "confidence": conf,
                    })

    # (c) Llama 3.2 writes short explanations and fix suggestions for warnings/fails ONLY
    actionable = [item for item in checks if item["status"] in ("warning", "fail")]
    llm_model = None
    if actionable and include_ai_explanations:
        prompt_items = [
            {
                "id": item["id"],
                "status": item["status"],
                "title": item["title"],
                "expected": str(item["expected"]),
                "found": str(item["found"]),
            }
            for item in actionable[:15]
        ]
        prompt = (
            "You are an academic document formatting assistant. For each issue below, write ONE concise sentence "
            "explaining why it matters and how the student can fix it. Do NOT change the status (fail/warning).\n"
            "Return ONLY a JSON object mapping each item id to its short fix suggestion string.\n"
            f"Issues:\n{json.dumps(prompt_items)}"
        )
        try:
            raw_text, llm_model = ask(prompt, max_tokens=450, temperature=0.1)
            json_match = re.search(r"\{[\s\S]*\}", raw_text)
            if json_match:
                suggestions_map = json.loads(json_match.group(0))
                if isinstance(suggestions_map, dict):
                    for item in actionable:
                        tip = suggestions_map.get(item["id"])
                        if isinstance(tip, str) and tip.strip():
                            item["suggestion"] = tip.strip()
        except Exception as exc:
            logger.info("Skipping Llama 3.2 template explanations: %s", exc)

    for item in actionable:
        if not item.get("suggestion"):
            item["suggestion"] = f"Adjust '{item['title']}' to match the template expectation ({item['expected']})."

    pass_count = sum(1 for c in checks if c["status"] == "pass")
    warning_count = sum(1 for c in checks if c["status"] == "warning")
    fail_count = sum(1 for c in checks if c["status"] == "fail")
    overall_status = "failed" if fail_count > 0 else "warnings" if warning_count > 0 else "passed"

    elapsed_ms = (time.perf_counter() - started) * 1000
    logger.info(
        "template check complete status=%s pass=%d warn=%d fail=%d duration_ms=%.1f",
        overall_status,
        pass_count,
        warning_count,
        fail_count,
        elapsed_ms,
    )
    return {
        "overallStatus": overall_status,
        "summary": {
            "passCount": pass_count,
            "warningCount": warning_count,
            "failCount": fail_count,
            "totalChecks": len(checks),
            "wordCount": obs_words,
            "pageCount": obs_pages,
        },
        "items": checks,
        "models": {
            "embeddingModel": embedding_model,
            "explanationModel": llm_model,
        },
        "checkedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }

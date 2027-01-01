import base64
import difflib
import io
import json
import logging
import os
import re
import threading
import time
import uuid
from pathlib import Path

import numpy as np
from fastapi import HTTPException
from pydantic import BaseModel, Field, model_validator

from app.embeddings import CACHE_DIR, encode_texts
from app.llm import ask

logger = logging.getLogger("ai_service.summarizer")

CHUNK_WORD_TARGET = 300
NUM_BANDS = 10
MAX_RETRIES = 3
SUPPORTED_EXTENSIONS = {".docx", ".pdf", ".txt"}


class SummarizeRequest(BaseModel):
    file_path: str | None = Field(default=None, alias="filePath", max_length=1000)
    filename: str | None = Field(default=None, max_length=255)
    content_base64: str | None = Field(default=None, alias="contentBase64")
    text: str | None = Field(default=None, max_length=2_000_000)
    document_title: str | None = Field(default=None, alias="documentTitle", max_length=240)

    model_config = {"populate_by_name": True}

    @model_validator(mode="after")
    def validate_source(self):
        if not self.file_path and not self.content_base64 and not self.text:
            raise ValueError("Provide filePath, contentBase64, or text to summarize")
        if self.content_base64 and not self.filename:
            raise ValueError("filename is required when sending contentBase64")
        return self


class VersionCompareDocument(BaseModel):
    file_path: str | None = Field(default=None, alias="filePath", max_length=1000)
    filename: str = Field(min_length=1, max_length=255)
    content_base64: str | None = Field(default=None, alias="contentBase64")
    version: int | None = None

    model_config = {"populate_by_name": True}

    @model_validator(mode="after")
    def validate_source(self):
        if not self.file_path and not self.content_base64:
            raise ValueError("Provide filePath or contentBase64 for each document")
        return self


class VersionCompareRequest(BaseModel):
    left: VersionCompareDocument
    right: VersionCompareDocument


def _extract_docx_text(raw_bytes: bytes) -> tuple[str, list[dict]]:
    from docx import Document

    document = Document(io.BytesIO(raw_bytes))
    segments: list[str] = []
    for paragraph in document.paragraphs:
        text = paragraph.text.strip()
        if text:
            segments.append(text)
    for table in document.tables:
        for row in table.rows:
            row_cells = [re.sub(r"\s+", " ", cell.text).strip() for cell in row.cells]
            row_text = " | ".join(cell for cell in row_cells if cell)
            if row_text:
                segments.append(row_text)
    full_text = "\n\n".join(segments)
    return full_text, [{"label": "Document body & tables", "wordCount": len(full_text.split())}]


def _extract_pdf_text(raw_bytes: bytes) -> tuple[str, list[dict]]:
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(raw_bytes))
    pages: list[str] = []
    page_refs: list[dict] = []
    for page_num, page in enumerate(reader.pages, start=1):
        extracted = (page.extract_text() or "").strip()
        if extracted:
            pages.append(extracted)
            page_refs.append({"page": page_num, "wordCount": len(extracted.split())})
    return "\n\n".join(pages), page_refs


def _extract_txt_text(raw_bytes: bytes) -> tuple[str, list[dict]]:
    try:
        decoded = raw_bytes.decode("utf-8")
    except UnicodeDecodeError:
        decoded = raw_bytes.decode("latin-1", errors="replace")
    return decoded.strip(), [{"label": "Text file", "wordCount": len(decoded.split())}]


def read_document_text(request: SummarizeRequest) -> tuple[str, list[dict], float]:
    started = time.perf_counter()

    if request.text and request.text.strip():
        text = request.text.strip()
        elapsed_ms = (time.perf_counter() - started) * 1000
        logger.info("read step completed source=text chars=%d duration_ms=%.1f", len(text), elapsed_ms)
        return text, [{"label": "Provided text", "wordCount": len(text.split())}], elapsed_ms

    if request.content_base64 is not None:
        ext = Path(request.filename or "").suffix.lower()
        if ext not in SUPPORTED_EXTENSIONS:
            raise ValueError(f"Unsupported document extension: {ext or 'unknown'}")
        raw_bytes = base64.b64decode(request.content_base64)
    else:
        path = Path(request.file_path or "")
        ext = path.suffix.lower()
        if ext not in SUPPORTED_EXTENSIONS:
            raise ValueError(f"Unsupported document extension: {ext or 'unknown'}")
        if not path.is_file():
            raise FileNotFoundError(f"Document file not found: {path}")
        raw_bytes = path.read_bytes()

    if ext == ".docx":
        text, references = _extract_docx_text(raw_bytes)
    elif ext == ".pdf":
        text, references = _extract_pdf_text(raw_bytes)
    else:
        text, references = _extract_txt_text(raw_bytes)

    elapsed_ms = (time.perf_counter() - started) * 1000
    logger.info(
        "read step completed ext=%s chars=%d words=%d duration_ms=%.1f",
        ext,
        len(text),
        len(text.split()),
        elapsed_ms,
    )
    return text, references, elapsed_ms


def chunk_text_by_words(text: str, words_per_chunk: int = CHUNK_WORD_TARGET) -> list[str]:
    words = re.findall(r"\S+", text)
    if not words:
        return []
    return [
        " ".join(words[start:start + words_per_chunk])
        for start in range(0, len(words), words_per_chunk)
    ]


def select_representative_chunks(
    chunks: list[str],
    num_bands: int = NUM_BANDS,
) -> tuple[str, list[dict], float]:
    started = time.perf_counter()
    model_name, embeddings = encode_texts(chunks, use_cache=True)

    centroid = np.mean(embeddings, axis=0)
    centroid_norm = float(np.linalg.norm(centroid))
    if centroid_norm > 0:
        centroid = centroid / centroid_norm

    similarities = embeddings @ centroid
    band_count = min(num_bands, len(chunks))
    bands = np.array_split(np.arange(len(chunks)), band_count)

    selected: list[dict] = []
    for band_idx, indices in enumerate(bands, start=1):
        if len(indices) == 0:
            continue
        band_scores = similarities[indices]
        best_local_pos = int(np.argmax(band_scores))
        chunk_idx = int(indices[best_local_pos])
        selected.append({
            "band": band_idx,
            "chunkIndex": chunk_idx + 1,
            "centroidSimilarity": float(similarities[chunk_idx]),
            "text": chunks[chunk_idx],
        })

    embed_ms = (time.perf_counter() - started) * 1000
    logger.info(
        "embed step completed chunks=%d selected=%d duration_ms=%.1f",
        len(chunks),
        len(selected),
        embed_ms,
    )
    return model_name, selected, embed_ms


def build_summary_prompt(selected_chunks: list[dict], document_title: str | None = None) -> str:
    excerpts = "\n\n".join(
        f"[Section {item['band']} / Chunk {item['chunkIndex']}]\n{item['text']}"
        for item in selected_chunks
    )
    title_line = f"Document Title: {document_title}\n" if document_title else ""
    return (
        "You are an academic research assistant at Werabe University. "
        "Summarize the following excerpts from a graduation project document into an abstract of about 20 lines.\n"
        "Strict rules:\n"
        "1. Cover: (a) Problem statement, (b) Objectives, (c) Methodology / Method, and (d) Results / Expected outcomes.\n"
        "2. Use ONLY facts explicitly present in the provided excerpts. Do not invent numbers, citations, tools, or claims.\n"
        "3. If a section (such as results) is not yet present in the text, state concisely that it is not reported in the provided document.\n"
        "4. Write clear, cohesive academic prose in roughly 20 lines.\n\n"
        f"{title_line}"
        f"Excerpts:\n{excerpts}\n\n"
        "Abstract:"
    )


def summarize_document_sync(payload: dict) -> dict:
    request = SummarizeRequest.model_validate(payload)
    text, source_refs, read_ms = read_document_text(request)
    if not text.strip():
        raise ValueError("The document contains no readable text to summarize")

    chunks = chunk_text_by_words(text, CHUNK_WORD_TARGET)
    if not chunks:
        raise ValueError("The document contains no readable words to summarize")

    embedding_model, selected, embed_ms = select_representative_chunks(chunks, NUM_BANDS)

    llm_started = time.perf_counter()
    prompt = build_summary_prompt(selected, request.document_title)
    summary_text, llm_model = ask(prompt, max_tokens=700, temperature=0.2)
    llm_ms = (time.perf_counter() - llm_started) * 1000
    logger.info("llm summarize step completed model=%s duration_ms=%.1f", llm_model, llm_ms)

    return {
        "summary": summary_text,
        "aiGenerated": True,
        "reviewRequired": True,
        "disclaimer": "AI-generated abstract. Review carefully against the source document before finalizing feedback.",
        "modelName": llm_model,
        "embeddingModel": embedding_model,
        "wordCount": len(text.split()),
        "totalChunks": len(chunks),
        "selectedChunks": [
            {
                "band": item["band"],
                "chunkIndex": item["chunkIndex"],
                "centroidSimilarity": round(item["centroidSimilarity"], 4),
                "excerpt": item["text"][:220] + ("..." if len(item["text"]) > 220 else ""),
            }
            for item in selected
        ],
        "sourceReferences": source_refs,
        "timingsMs": {
            "read": round(read_ms, 1),
            "embed": round(embed_ms, 1),
            "llm": round(llm_ms, 1),
        },
    }


def compare_documents_sync(payload: dict) -> dict:
    req = VersionCompareRequest.model_validate(payload)
    left_text, left_refs, _ = read_document_text(
        SummarizeRequest(
            filePath=req.left.file_path,
            filename=req.left.filename,
            contentBase64=req.left.content_base64,
        )
    )
    right_text, right_refs, _ = read_document_text(
        SummarizeRequest(
            filePath=req.right.file_path,
            filename=req.right.filename,
            contentBase64=req.right.content_base64,
        )
    )

    left_lines = [line.strip() for line in left_text.splitlines() if line.strip()]
    right_lines = [line.strip() for line in right_text.splitlines() if line.strip()]

    matcher = difflib.SequenceMatcher(a=left_lines, b=right_lines)
    added: list[str] = []
    removed: list[str] = []
    unchanged_count = 0
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            unchanged_count += (i2 - i1)
        elif tag in ("replace", "delete"):
            removed.extend(left_lines[i1:i2])
        if tag in ("replace", "insert"):
            added.extend(right_lines[j1:j2])

    similarity_score = None
    embedding_model = None
    if left_text.strip() and right_text.strip():
        embedding_model, matrix = encode_texts(
            [left_text[:9500], right_text[:9500]],
            use_cache=True,
        )
        similarity_score = float(np.clip(matrix[0] @ matrix[1], -1.0, 1.0))

    left_words = len(left_text.split())
    right_words = len(right_text.split())
    return {
        "left": {
            "filename": req.left.filename,
            "version": req.left.version,
            "wordCount": left_words,
            "lineCount": len(left_lines),
            "references": left_refs,
        },
        "right": {
            "filename": req.right.filename,
            "version": req.right.version,
            "wordCount": right_words,
            "lineCount": len(right_lines),
            "references": right_refs,
        },
        "wordCountDelta": right_words - left_words,
        "unchangedLineCount": unchanged_count,
        "similarityScore": similarity_score,
        "similarityModel": embedding_model,
        "addedLines": added[:100],
        "removedLines": removed[:100],
        "totalAddedCount": len(added),
        "totalRemovedCount": len(removed),
    }


# Backward-compatible helpers imported directly by tests/main
_jobs_lock = threading.Lock()
_memory_jobs: dict[str, dict] = {}


def _job_file_path(task_id: str) -> Path:
    return CACHE_DIR / "jobs" / f"{task_id}.json"


def save_job_state(task_id: str, state: dict) -> None:
    with _jobs_lock:
        _memory_jobs[task_id] = state
    file_path = _job_file_path(task_id)
    try:
        file_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = file_path.with_suffix(".tmp")
        tmp_path.write_text(json.dumps(state), encoding="utf-8")
        os.replace(tmp_path, file_path)
    except OSError:
        pass


def load_job_state(task_id: str) -> dict | None:
    with _jobs_lock:
        if task_id in _memory_jobs:
            return dict(_memory_jobs[task_id])
    file_path = _job_file_path(task_id)
    if file_path.is_file():
        try:
            data = json.loads(file_path.read_text(encoding="utf-8"))
            with _jobs_lock:
                _memory_jobs[task_id] = data
            return dict(data)
        except Exception:
            return None
    return None


def _can_use_celery() -> bool:
    mode = os.getenv("SUMMARIZE_DISPATCH_MODE", "auto").strip().lower()
    if mode == "thread":
        return False
    redis_url = os.getenv("REDIS_URL", "redis://localhost:6379/0")
    try:
        import redis
        client = redis.Redis.from_url(redis_url, socket_connect_timeout=0.5, socket_timeout=0.5)
        if not client.ping():
            return False
    except Exception:
        return False

    if mode == "celery":
        return True
    try:
        from app.celery_app import celery_app
        if celery_app.conf.task_always_eager:
            return True
        active = celery_app.control.ping(timeout=0.5)
        return bool(active)
    except Exception:
        return False


def dispatch_background_job(job_type: str, payload: dict) -> dict:
    if _can_use_celery():
        try:
            from app.tasks import get_task_for_job_type

            task_fn = get_task_for_job_type(job_type)
            async_result = task_fn.delay(payload)
            task_id = str(async_result.id)
            save_job_state(task_id, {
                "taskId": task_id,
                "jobType": job_type,
                "status": "Pending",
                "attempts": 0,
                "result": None,
                "error": None,
                "backend": "celery",
            })
            return {"taskId": task_id, "jobType": job_type, "status": "Pending", "backend": "celery"}
        except Exception as error:
            logger.warning("Celery dispatch failed (%s), falling back to thread worker: %s", job_type, error)

    task_id = str(uuid.uuid4())
    save_job_state(task_id, {
        "taskId": task_id,
        "jobType": job_type,
        "status": "Pending",
        "attempts": 0,
        "result": None,
        "error": None,
        "backend": "thread",
    })
    worker = threading.Thread(
        target=_run_thread_generic_job,
        args=(task_id, job_type, payload),
        name=f"{job_type}-{task_id[:8]}",
        daemon=True,
    )
    worker.start()
    return {"taskId": task_id, "jobType": job_type, "status": "Pending", "backend": "thread"}


def execute_job_payload(job_type: str, payload: dict) -> dict:
    if job_type == "summarize":
        return summarize_document_sync(payload)
    if job_type == "template_check":
        from app.templates_ai import TemplateCheckRequest, _load_bytes, check_document_against_profile

        req = TemplateCheckRequest.model_validate(payload)
        raw_bytes = _load_bytes(req.file_path, req.content_base64)
        return check_document_against_profile(
            req.filename,
            raw_bytes,
            req.confirmed_profile,
            heading_threshold=req.heading_threshold,
            include_ai_explanations=req.include_ai_explanations,
        )
    if job_type == "grammar_check":
        from app.grammar import GrammarCheckRequest, check_grammar

        req = GrammarCheckRequest.model_validate(payload)
        return check_grammar(req)
    if job_type == "version_compare":
        return compare_documents_sync(payload)
    raise ValueError(f"Unsupported background job type: {job_type}")


def _run_thread_generic_job(task_id: str, job_type: str, payload: dict) -> None:
    from app.grammar import JavaRuntimeMissingError

    last_error = None
    for attempt in range(1, MAX_RETRIES + 2):
        save_job_state(task_id, {
            "taskId": task_id,
            "jobType": job_type,
            "status": "Processing",
            "attempts": attempt,
            "result": None,
            "error": None,
            "backend": "thread",
        })
        try:
            result = execute_job_payload(job_type, payload)
            save_job_state(task_id, {
                "taskId": task_id,
                "jobType": job_type,
                "status": "Completed",
                "attempts": attempt,
                "result": result,
                "error": None,
                "backend": "thread",
            })
            return
        except JavaRuntimeMissingError as exc:
            last_error = str(exc)
            break
        except HTTPException as exc:
            last_error = exc.detail
        except Exception as exc:
            last_error = str(exc)

        logger.warning(
            "Thread job (%s) attempt %d/%d failed for task=%s: %s",
            job_type,
            attempt,
            MAX_RETRIES + 1,
            task_id,
            last_error,
        )
        if attempt <= MAX_RETRIES:
            time.sleep(min(2.0, 0.25 * attempt))

    save_job_state(task_id, {
        "taskId": task_id,
        "jobType": job_type,
        "status": "Failed",
        "attempts": MAX_RETRIES + 1,
        "result": None,
        "error": str(last_error or "Job failed"),
        "backend": "thread",
    })


def dispatch_summarization_job(request: SummarizeRequest) -> dict:
    return dispatch_background_job("summarize", request.model_dump(by_alias=True))


def get_summarization_job_status(task_id: str) -> dict:
    stored = load_job_state(task_id)
    if stored and stored.get("backend") == "thread":
        return stored

    if stored and stored.get("backend") == "celery":
        try:
            from celery.result import AsyncResult
            from app.celery_app import celery_app

            async_result = AsyncResult(task_id, app=celery_app)
            raw_state = (async_result.state or "PENDING").upper()
            if raw_state == "PENDING":
                return {**stored, "status": "Pending"}
            if raw_state in {"RECEIVED", "STARTED", "PROGRESS", "RETRY"}:
                meta = async_result.info if isinstance(async_result.info, dict) else {}
                return {
                    "taskId": task_id,
                    "jobType": stored.get("jobType"),
                    "status": "Processing",
                    "attempts": int(meta.get("attempts", stored.get("attempts", 1))),
                    "result": None,
                    "error": meta.get("error"),
                    "backend": "celery",
                }
            if raw_state == "SUCCESS":
                return {
                    "taskId": task_id,
                    "jobType": stored.get("jobType"),
                    "status": "Completed",
                    "attempts": int(stored.get("attempts", 1)),
                    "result": async_result.result,
                    "error": None,
                    "backend": "celery",
                }
            if raw_state in {"FAILURE", "REVOKED"}:
                return {
                    "taskId": task_id,
                    "jobType": stored.get("jobType"),
                    "status": "Failed",
                    "attempts": MAX_RETRIES + 1,
                    "result": None,
                    "error": str(async_result.result),
                    "backend": "celery",
                }
        except Exception:
            return stored

    if stored:
        return stored
    raise HTTPException(status_code=404, detail="Background AI task not found")

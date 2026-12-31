import hashlib
import logging
import os
import re
import threading
import time
from pathlib import Path

import numpy as np
from fastapi import HTTPException

logger = logging.getLogger("ai_service.embeddings")

DEFAULT_EMBEDDING_MODEL = "sentence-transformers/all-MiniLM-L6-v2"
EMBEDDING_BATCH_SIZE = 64
MAX_MEMORY_CACHE_ENTRIES = 10000
CACHE_DIR = Path(os.getenv("AI_CACHE_DIR", str(Path(__file__).resolve().parent.parent / ".cache")))

_model_lock = threading.Lock()
_cache_lock = threading.Lock()
_loaded_model_name: str | None = None
_loaded_model = None
_memory_cache: dict[str, np.ndarray] = {}


def _model_slug(model_name: str) -> str:
    return re.sub(r"[^a-zA-Z0-9._-]+", "_", model_name).strip("_") or "default"


def _text_sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _cache_file_path(model_name: str, digest: str) -> Path:
    return CACHE_DIR / "embeddings" / _model_slug(model_name) / f"{digest}.npy"


def _read_cached_vector(model_name: str, digest: str) -> np.ndarray | None:
    cache_key = f"{model_name}:{digest}"
    with _cache_lock:
        if cache_key in _memory_cache:
            return _memory_cache[cache_key]

    file_path = _cache_file_path(model_name, digest)
    if file_path.is_file():
        try:
            vector = np.load(file_path, allow_pickle=False)
            if isinstance(vector, np.ndarray) and vector.ndim == 1 and vector.size > 0:
                vector = vector.astype(np.float32, copy=False)
                _store_memory_cache(cache_key, vector)
                return vector
        except Exception:
            try:
                file_path.unlink(missing_ok=True)
            except OSError:
                pass
    return None


def _store_memory_cache(cache_key: str, vector: np.ndarray) -> None:
    with _cache_lock:
        if len(_memory_cache) >= MAX_MEMORY_CACHE_ENTRIES:
            oldest_key = next(iter(_memory_cache))
            _memory_cache.pop(oldest_key, None)
        _memory_cache[cache_key] = vector


def _write_cached_vector(model_name: str, digest: str, vector: np.ndarray) -> None:
    cache_key = f"{model_name}:{digest}"
    vector_f32 = np.asarray(vector, dtype=np.float32)
    _store_memory_cache(cache_key, vector_f32)
    file_path = _cache_file_path(model_name, digest)
    try:
        file_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = file_path.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp.npy")
        with open(tmp_path, "wb") as handle:
            np.save(handle, vector_f32, allow_pickle=False)
        os.replace(tmp_path, file_path)
    except OSError as error:
        logger.debug("Could not persist embedding cache file: %s", error)


def clear_embedding_cache() -> None:
    with _cache_lock:
        _memory_cache.clear()


def load_embedding_model():
    global _loaded_model_name, _loaded_model
    target_model = os.getenv("AI_EMBEDDING_MODEL", DEFAULT_EMBEDDING_MODEL)
    if _loaded_model is not None and _loaded_model_name == target_model:
        return _loaded_model_name, _loaded_model

    with _model_lock:
        if _loaded_model is not None and _loaded_model_name == target_model:
            return _loaded_model_name, _loaded_model

        try:
            from sentence_transformers import SentenceTransformer
        except (ImportError, OSError) as error:
            raise HTTPException(
                status_code=503,
                detail="Sentence-embedding dependencies could not be loaded; install the AI service requirements in a compatible Python environment",
            ) from error

        try:
            started = time.perf_counter()
            model = SentenceTransformer(target_model)
            # Warm-up inference so first request is fast
            model.encode(["AI-GPMS embedding warm-up"], normalize_embeddings=True, show_progress_bar=False)
            elapsed_ms = (time.perf_counter() - started) * 1000
            logger.info("Loaded and warmed embedding model=%s duration_ms=%.1f", target_model, elapsed_ms)
            _loaded_model_name = target_model
            _loaded_model = model
            return _loaded_model_name, _loaded_model
        except (OSError, RuntimeError) as error:
            raise HTTPException(
                status_code=503,
                detail=f"The configured sentence-embedding model is unavailable: {target_model}",
            ) from error


def warmup_embedding_model() -> None:
    try:
        load_embedding_model()
    except HTTPException as error:
        logger.warning("Embedding warm-up skipped at startup: %s", error.detail)


def encode_texts(texts: list[str], use_cache: bool = True) -> tuple[str, np.ndarray]:
    if not texts:
        model_name, _ = load_embedding_model()
        return model_name, np.zeros((0, 0), dtype=np.float32)

    started = time.perf_counter()
    model_name, model = load_embedding_model()

    results: list[np.ndarray | None] = [None] * len(texts)
    missing_indices: dict[str, list[int]] = {}
    missing_texts: list[tuple[str, str]] = []

    if use_cache:
        for idx, text in enumerate(texts):
            digest = _text_sha256(text)
            cached = _read_cached_vector(model_name, digest)
            if cached is not None:
                results[idx] = cached
            else:
                if digest not in missing_indices:
                    missing_indices[digest] = []
                    missing_texts.append((digest, text))
                missing_indices[digest].append(idx)
    else:
        for idx, text in enumerate(texts):
            digest = _text_sha256(text)
            if digest not in missing_indices:
                missing_indices[digest] = []
                missing_texts.append((digest, text))
            missing_indices[digest].append(idx)

    if missing_texts:
        raw_vectors = model.encode(
            [item[1] for item in missing_texts],
            batch_size=EMBEDDING_BATCH_SIZE,
            normalize_embeddings=True,
            show_progress_bar=False,
        )
        encoded_matrix = np.asarray(raw_vectors, dtype=np.float32)
        if encoded_matrix.ndim == 1:
            encoded_matrix = encoded_matrix.reshape(1, -1)
        for row_idx, (digest, _text) in enumerate(missing_texts):
            vec = encoded_matrix[row_idx]
            norm = float(np.linalg.norm(vec))
            if norm > 0 and abs(norm - 1.0) > 1e-4:
                vec = vec / norm
            if use_cache:
                _write_cached_vector(model_name, digest, vec)
            for target_idx in missing_indices[digest]:
                results[target_idx] = vec

    matrix = np.vstack(results).astype(np.float32, copy=False)
    elapsed_ms = (time.perf_counter() - started) * 1000
    logger.info(
        "embed step completed total=%d cache_misses=%d duration_ms=%.1f",
        len(texts),
        len(missing_texts),
        elapsed_ms,
    )
    return model_name, matrix


def compute_pair_scores(
    items: list[tuple[str, str]],
    pairs: list[tuple[str, str]],
) -> tuple[str, list[dict]]:
    model_name, matrix = encode_texts([text for _id, text in items])
    index = {item_id: position for position, (item_id, _text) in enumerate(items)}

    left_indices = np.fromiter((index[left_id] for left_id, _ in pairs), dtype=np.int64, count=len(pairs))
    right_indices = np.fromiter((index[right_id] for _, right_id in pairs), dtype=np.int64, count=len(pairs))

    if len(items) <= 2000:
        similarity_matrix = matrix @ matrix.T
        raw_scores = similarity_matrix[left_indices, right_indices]
    else:
        raw_scores = np.sum(matrix[left_indices] * matrix[right_indices], axis=1)

    clipped = np.clip(raw_scores, -1.0, 1.0)
    scores = [
        {
            "leftId": left_id,
            "rightId": right_id,
            "score": float(score),
        }
        for (left_id, right_id), score in zip(pairs, clipped.tolist())
    ]
    return model_name, scores


def search_similar_items(
    query: str,
    items: list[tuple[str, str]],
    top_k: int = 10,
    min_score: float = -1.0,
) -> tuple[str, list[dict]]:
    if not items:
        model_name, _ = load_embedding_model()
        return model_name, []

    all_texts = [query] + [text for _id, text in items]
    model_name, matrix = encode_texts(all_texts)
    query_vec = matrix[0]
    corpus_matrix = matrix[1:]
    raw_scores = corpus_matrix @ query_vec
    clipped = np.clip(raw_scores, -1.0, 1.0)

    ranked_indices = np.argsort(-clipped)
    matches = []
    for idx in ranked_indices:
        score = float(clipped[idx])
        if score < min_score:
            continue
        matches.append({
            "id": items[int(idx)][0],
            "score": score,
        })
        if len(matches) >= top_k:
            break
    return model_name, matches


def match_staff_candidates(
    projects: list[tuple[str, str]],
    staff: list[dict],
    top_k: int | None = None,
) -> tuple[str, list[dict]]:
    if not projects or not staff:
        model_name, _ = load_embedding_model()
        return model_name, [{"projectId": pid, "candidates": []} for pid, _ in projects]

    all_texts = [text for _pid, text in projects] + [member["text"] for member in staff]
    model_name, matrix = encode_texts(all_texts)
    project_matrix = matrix[:len(projects)]
    staff_matrix = matrix[len(projects):]
    similarity_matrix = np.clip(project_matrix @ staff_matrix.T, -1.0, 1.0)

    matches = []
    for p_idx, (project_id, _text) in enumerate(projects):
        row_scores = similarity_matrix[p_idx]
        candidates = []
        for s_idx, member in enumerate(staff):
            active_workload = int(member.get("activeWorkload", 0))
            max_workload = member.get("maxWorkload")
            at_capacity = max_workload is not None and active_workload >= int(max_workload)
            candidates.append({
                "id": member["id"],
                "score": float(row_scores[s_idx]),
                "activeWorkload": active_workload,
                "maxWorkload": max_workload,
                "atCapacity": at_capacity,
            })
        candidates.sort(
            key=lambda item: (item["atCapacity"], -item["score"], item["activeWorkload"], item["id"]),
        )
        if top_k is not None:
            candidates = candidates[:top_k]
        matches.append({
            "projectId": project_id,
            "candidates": candidates,
        })
    return model_name, matches

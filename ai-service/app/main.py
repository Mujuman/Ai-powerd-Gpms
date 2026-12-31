from contextlib import asynccontextmanager
import logging

from fastapi import Depends, FastAPI
from pydantic import BaseModel, Field, model_validator

from app.auth import verify_service_token
from app.embeddings import (
    compute_pair_scores,
    match_staff_candidates,
    search_similar_items,
    warmup_embedding_model,
)
from app.grammar import GrammarCheckRequest, check_grammar
from app.llm import is_ollama_reachable
from app.summarizer import (
    SummarizeRequest,
    dispatch_summarization_job,
    get_summarization_job_status,
)
from app.titles import TitleRecommendationRequest, recommend_project_titles

logging.basicConfig(level=logging.INFO)


class SimilarityItem(BaseModel):
    id: str = Field(min_length=1, max_length=80)
    text: str = Field(min_length=1, max_length=10000)


class SimilarityPair(BaseModel):
    left_id: str = Field(alias="leftId", min_length=1, max_length=80)
    right_id: str = Field(alias="rightId", min_length=1, max_length=80)


class SimilarityRequest(BaseModel):
    items: list[SimilarityItem] = Field(min_length=2, max_length=5000)
    pairs: list[SimilarityPair] = Field(min_length=1, max_length=500000)

    @model_validator(mode="after")
    def validate_pairs(self):
        ids = {item.id for item in self.items}
        if len(ids) != len(self.items):
            raise ValueError("Similarity item IDs must be unique")
        if any(pair.left_id not in ids or pair.right_id not in ids for pair in self.pairs):
            raise ValueError("Every similarity pair must reference an item")
        comparisons = {
            tuple(sorted((pair.left_id, pair.right_id)))
            for pair in self.pairs
        }
        if len(comparisons) != len(self.pairs):
            raise ValueError("Similarity pairs must be unique")
        return self


class SimilaritySearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=10000)
    items: list[SimilarityItem] = Field(min_length=1, max_length=5000)
    top_k: int = Field(default=10, alias="topK", ge=1, le=200)
    min_score: float = Field(default=-1.0, alias="minScore", ge=-1.0, le=1.0)

    model_config = {"populate_by_name": True}


class StaffMatchCandidate(BaseModel):
    id: str = Field(min_length=1, max_length=80)
    text: str = Field(min_length=1, max_length=10000)
    active_workload: int = Field(default=0, alias="activeWorkload", ge=0)
    max_workload: int | None = Field(default=None, alias="maxWorkload", ge=1)

    model_config = {"populate_by_name": True}


class MatchStaffRequest(BaseModel):
    projects: list[SimilarityItem] = Field(min_length=1, max_length=5000)
    staff: list[StaffMatchCandidate] = Field(min_length=1, max_length=1000)
    top_k: int | None = Field(default=None, alias="topK", ge=1, le=100)

    model_config = {"populate_by_name": True}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    warmup_embedding_model()
    yield


app = FastAPI(title="AI-GPMS Internal AI Service", version="0.2.0", lifespan=lifespan)


@app.get("/health")
def health() -> dict:
    return {
        "status": "ok",
        "service": "ai-service",
        "ollamaReachable": is_ollama_reachable(),
    }


@app.post("/api/v1/similarity")
def similarity(
    request: SimilarityRequest,
    _token: str = Depends(verify_service_token),
) -> dict:
    model_name, scores = compute_pair_scores(
        [(item.id, item.text) for item in request.items],
        [(pair.left_id, pair.right_id) for pair in request.pairs],
    )
    return {"modelName": model_name, "scores": scores}


@app.post("/api/v1/similarity/search")
def similarity_search(
    request: SimilaritySearchRequest,
    _token: str = Depends(verify_service_token),
) -> dict:
    model_name, matches = search_similar_items(
        request.query,
        [(item.id, item.text) for item in request.items],
        top_k=request.top_k,
        min_score=request.min_score,
    )
    return {"modelName": model_name, "matches": matches}


@app.post("/api/v1/match-staff")
def match_staff(
    request: MatchStaffRequest,
    _token: str = Depends(verify_service_token),
) -> dict:
    model_name, matches = match_staff_candidates(
        [(project.id, project.text) for project in request.projects],
        [candidate.model_dump(by_alias=True) for candidate in request.staff],
        top_k=request.top_k,
    )
    return {"modelName": model_name, "matches": matches}


@app.post("/api/v1/title-recommendations")
def title_recommendations(
    request: TitleRecommendationRequest,
    _token: str = Depends(verify_service_token),
) -> dict:
    return recommend_project_titles(request)


@app.post("/api/v1/summarize")
def start_summarization(
    request: SummarizeRequest,
    _token: str = Depends(verify_service_token),
) -> dict:
    return dispatch_summarization_job(request)


@app.get("/api/v1/summarize/{task_id}")
def get_summarization_status(
    task_id: str,
    _token: str = Depends(verify_service_token),
) -> dict:
    return get_summarization_job_status(task_id)


@app.post("/api/v1/grammar-check")
def grammar_check(
    request: GrammarCheckRequest,
    _token: str = Depends(verify_service_token),
) -> dict:
    return check_grammar(request)

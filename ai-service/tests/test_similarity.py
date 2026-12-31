import builtins
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from fastapi import HTTPException
from pydantic import ValidationError

from app import embeddings
from app.auth import verify_service_token
from app.main import (
    MatchStaffRequest,
    SimilarityRequest,
    SimilaritySearchRequest,
    match_staff,
    similarity,
    similarity_search,
)


def create_request(pairs=None):
    return SimilarityRequest.model_validate({
        "items": [
            {"id": "project-a", "text": "campus water monitoring"},
            {"id": "project-b", "text": "water use monitoring on campus"},
        ],
        "pairs": pairs or [{"leftId": "project-a", "rightId": "project-b"}],
    })


class FakeModel:
    def __init__(self):
        self.calls = []

    def encode(self, texts, **kwargs):
        self.calls.append((list(texts), kwargs))
        mapping = {
            "campus water monitoring": [1.0, 0.0],
            "water use monitoring on campus": [0.8, 0.6],
            "smart irrigation sensor": [0.6, 0.8],
            "distributed systems research": [0.0, 1.0],
        }
        return np.array([mapping.get(t, [1.0, 0.0]) for t in texts], dtype=np.float32)


class SimilarityServiceTests(unittest.TestCase):
    def setUp(self):
        embeddings.clear_embedding_cache()

    def test_requires_a_configured_and_matching_token(self):
        request = create_request()
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("AI_SERVICE_TOKEN", None)
            with self.assertRaises(HTTPException) as missing_token:
                token = verify_service_token("anything")
                similarity(request, token)
        self.assertEqual(missing_token.exception.status_code, 503)

        with patch.dict(os.environ, {"AI_SERVICE_TOKEN": "expected"}):
            with self.assertRaises(HTTPException) as invalid_token:
                token = verify_service_token("wrong")
                similarity(request, token)
        self.assertEqual(invalid_token.exception.status_code, 401)

    def test_returns_cosine_similarity_from_normalized_embeddings_and_caches(self):
        request = create_request()
        fake_model = FakeModel()
        with tempfile.TemporaryDirectory() as tmpdir:
            with (
                patch.object(embeddings, "CACHE_DIR", Path(tmpdir)),
                patch("app.embeddings.load_embedding_model", return_value=("test-model", fake_model)),
            ):
                result1 = similarity(request, "expected")
                embeddings.clear_embedding_cache()
                result2 = similarity(request, "expected")

        self.assertEqual(result1["modelName"], "test-model")
        self.assertAlmostEqual(result1["scores"][0]["score"], 0.8, places=5)
        self.assertAlmostEqual(result2["scores"][0]["score"], 0.8, places=5)
        # Second call hit disk cache, so fake_model.encode ran only once
        self.assertEqual(len(fake_model.calls), 1)
        self.assertEqual(fake_model.calls[0][1]["batch_size"], 64)

    def test_similarity_search_and_match_staff(self):
        fake_model = FakeModel()
        with tempfile.TemporaryDirectory() as tmpdir:
            with (
                patch.object(embeddings, "CACHE_DIR", Path(tmpdir)),
                patch("app.embeddings.load_embedding_model", return_value=("test-model", fake_model)),
            ):
                search_req = SimilaritySearchRequest(
                    query="campus water monitoring",
                    items=[
                        {"id": "p1", "text": "water use monitoring on campus"},
                        {"id": "p2", "text": "distributed systems research"},
                    ],
                    topK=2,
                )
                search_res = similarity_search(search_req, "expected")
                self.assertEqual(search_res["matches"][0]["id"], "p1")
                self.assertAlmostEqual(search_res["matches"][0]["score"], 0.8, places=5)

                staff_req = MatchStaffRequest(
                    projects=[{"id": "g1", "text": "campus water monitoring"}],
                    staff=[
                        {"id": "s1", "text": "water use monitoring on campus", "activeWorkload": 4, "maxWorkload": 4},
                        {"id": "s2", "text": "smart irrigation sensor", "activeWorkload": 1, "maxWorkload": 4},
                    ],
                )
                staff_res = match_staff(staff_req, "expected")
                # s1 is at capacity so s2 comes first
                self.assertEqual(staff_res["matches"][0]["candidates"][0]["id"], "s2")
                self.assertTrue(staff_res["matches"][0]["candidates"][1]["atCapacity"])

    def test_returns_service_unavailable_when_embedding_runtime_cannot_load(self):
        request = create_request()
        original_import = builtins.__import__

        def block_sentence_transformers(name, *args, **kwargs):
            if name == "sentence_transformers":
                raise OSError("torch DLL loading was blocked")
            return original_import(name, *args, **kwargs)

        with (
            patch.object(embeddings, "_loaded_model", None),
            patch.object(embeddings, "_loaded_model_name", None),
            patch("builtins.__import__", side_effect=block_sentence_transformers),
        ):
            with self.assertRaises(HTTPException) as unavailable:
                similarity(request, "expected")

        self.assertEqual(unavailable.exception.status_code, 503)
        self.assertIn("dependencies could not be loaded", unavailable.exception.detail)

    def test_rejects_duplicate_or_reversed_comparison_pairs(self):
        with self.assertRaises(ValidationError):
            create_request([
                {"leftId": "project-a", "rightId": "project-b"},
                {"leftId": "project-b", "rightId": "project-a"},
            ])


if __name__ == "__main__":
    unittest.main()

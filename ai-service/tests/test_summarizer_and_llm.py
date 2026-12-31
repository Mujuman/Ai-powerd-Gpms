import base64
import io
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import numpy as np
import requests
from docx import Document
from fastapi import HTTPException

from app import embeddings, llm, summarizer
from app.main import get_summarization_status, health, start_summarization


class LlmAndSummarizerTests(unittest.TestCase):
    def setUp(self):
        embeddings.clear_embedding_cache()

    def test_llm_ask_uses_ollama_payload_and_retries_once(self):
        mock_session = MagicMock()
        fail_resp = MagicMock(status_code=503)
        ok_resp = MagicMock(status_code=200)
        ok_resp.json.return_value = {"response": "1. Smart Campus Water System"}
        mock_session.post.side_effect = [fail_resp, ok_resp]

        with (
            patch.dict(os.environ, {"OLLAMA_URL": "http://ollama.local:11434/", "OLLAMA_MODEL": "llama3.2"}),
            patch("app.llm.get_session", return_value=mock_session),
        ):
            text, model = llm.ask("Suggest titles", max_tokens=200, temperature=0.3)

        self.assertEqual(text, "1. Smart Campus Water System")
        self.assertEqual(model, "llama3.2")
        self.assertEqual(mock_session.post.call_count, 2)
        call_kwargs = mock_session.post.call_args.kwargs
        self.assertEqual(mock_session.post.call_args.args[0], "http://ollama.local:11434/api/generate")
        self.assertEqual(call_kwargs["json"]["stream"], False)
        self.assertEqual(call_kwargs["json"]["keep_alive"], "30m")
        self.assertEqual(call_kwargs["json"]["options"]["num_ctx"], 8192)
        self.assertEqual(call_kwargs["headers"]["ngrok-skip-browser-warning"], "true")

    def test_llm_ask_turns_connection_failure_into_503(self):
        mock_session = MagicMock()
        mock_session.post.side_effect = requests.ConnectionError("refused")

        with patch("app.llm.get_session", return_value=mock_session):
            with self.assertRaises(HTTPException) as exc:
                llm.ask("hello")
        self.assertEqual(exc.exception.status_code, 503)

    def test_health_does_not_expose_ollama_url(self):
        with (
            patch.dict(os.environ, {"OLLAMA_URL": "https://secret-tunnel.ngrok.app"}),
            patch("app.main.is_ollama_reachable", return_value=True),
        ):
            res = health()
        self.assertEqual(res, {"status": "ok", "service": "ai-service", "ollamaReachable": True})
        self.assertNotIn("secret-tunnel", str(res))

    def test_summarize_docx_with_tables_and_ten_band_selection(self):
        doc = Document()
        for i in range(15):
            doc.add_paragraph(" ".join([f"word{i}_{w}" for w in range(250)]))
        table = doc.add_table(rows=2, cols=2)
        table.cell(0, 0).text = "Metric"
        table.cell(0, 1).text = "Accuracy"
        table.cell(1, 0).text = "Model"
        table.cell(1, 1).text = "94%"
        buf = io.BytesIO()
        doc.save(buf)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")

        def fake_encode(texts, use_cache=True):
            rng = np.random.default_rng(42)
            vecs = rng.normal(size=(len(texts), 8)).astype(np.float32)
            vecs /= np.linalg.norm(vecs, axis=1, keepdims=True)
            return "test-minilm", vecs

        with (
            patch("app.summarizer.encode_texts", side_effect=fake_encode),
            patch("app.summarizer.ask", return_value=("Problem...\nObjectives...\nMethod...\nResults...", "llama3.2")) as mock_ask,
        ):
            result = summarizer.summarize_document_sync({
                "filename": "proposal.docx",
                "contentBase64": b64,
                "documentTitle": "Water System",
            })

        mock_ask.assert_called_once()
        self.assertEqual(result["modelName"], "llama3.2")
        self.assertEqual(len(result["selectedChunks"]), 10)
        self.assertIn("summary", result)
        self.assertIn("timingsMs", result)

    def test_summarize_async_thread_fallback_lifecycle(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            with (
                patch.object(summarizer, "CACHE_DIR", Path(tmpdir)),
                patch("app.summarizer._can_use_celery", return_value=False),
                patch("app.summarizer.summarize_document_sync", return_value={"summary": "Done abstract", "modelName": "llama3.2"}),
            ):
                req = summarizer.SummarizeRequest(text="Enough words " * 20)
                started = start_summarization(req, "expected")
                self.assertIn("taskId", started)

                import time
                status_resp = None
                for _ in range(30):
                    status_resp = get_summarization_status(started["taskId"], "expected")
                    if status_resp["status"] == "Completed":
                        break
                    time.sleep(0.05)

        self.assertIsNotNone(status_resp)
        self.assertEqual(status_resp["status"], "Completed")
        self.assertEqual(status_resp["result"]["summary"], "Done abstract")

    def test_grammar_check_heuristic_fallback(self):
        from app.grammar import GrammarCheckRequest, check_grammar

        req = GrammarCheckRequest(text="This is is a sample  text with repeated word.")
        original_import = __builtins__["__import__"] if isinstance(__builtins__, dict) else __builtins__.__import__

        def block_lt(name, *args, **kwargs):
            if name == "language_tool_python":
                raise ImportError("no javahome")
            return original_import(name, *args, **kwargs)

        with patch("builtins.__import__", side_effect=block_lt):
            res = check_grammar(req)
        self.assertEqual(res["engine"], "heuristic-grammar-baseline")
        self.assertGreaterEqual(res["issueCount"], 2)


if __name__ == "__main__":
    unittest.main()

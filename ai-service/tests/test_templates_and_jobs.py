import io
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

os.environ.setdefault("AI_SERVICE_TOKEN", "test-secret-token")

from app import summarizer, templates_ai  # noqa: E402


def _make_sample_docx(
    *,
    include_abstract: bool = True,
    font_name: str = "Times New Roman",
    font_size_pt: int = 12,
    headings: list[tuple[str, int]] | None = None,
) -> bytes:
    from docx import Document
    from docx.shared import Inches, Pt

    doc = Document()
    section = doc.sections[0]
    section.page_width = Inches(8.27)
    section.page_height = Inches(11.69)
    section.top_margin = Inches(1.0)
    section.bottom_margin = Inches(1.0)
    section.left_margin = Inches(1.25)
    section.right_margin = Inches(1.0)
    section.header.paragraphs[0].text = "Werabe University"
    section.footer.paragraphs[0].text = "Page 1"

    normal_style = doc.styles["Normal"]
    normal_style.font.name = font_name
    normal_style.font.size = Pt(font_size_pt)

    doc.add_paragraph("WERABE UNIVERSITY Graduation Project Template")
    doc.add_paragraph("Declaration: I hereby declare this is original work.")
    if include_abstract:
        doc.add_heading("Abstract", level=1)
        doc.add_paragraph("Maximum 30 pages. Minimum 4000 words required for final report.")
    doc.add_heading("Table of Contents", level=1)

    for text, level in headings or [
        ("1. Introduction", 1),
        ("1.1 Problem Statement", 2),
        ("2. Literature Review", 1),
        ("3. Methodology", 1),
        ("References", 1),
    ]:
        p = doc.add_heading(text, level=level)
        for run in p.runs:
            run.font.name = font_name

    p_body = doc.add_paragraph("Body paragraph " * 30)
    for run in p_body.runs:
        run.font.name = font_name
        run.font.size = Pt(font_size_pt)

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def _make_minimal_pdf(text: str = "Werabe University\n1. Introduction\nAbstract\nReferences\nPage 1") -> bytes:
    safe_lines = [line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)") for line in text.splitlines()]
    stream_ops = ["BT", "/F1 12 Tf", "72 720 Td"]
    for idx, line in enumerate(safe_lines):
        if idx > 0:
            stream_ops.append("0 -18 Td")
        stream_ops.append(f"({line}) Tj")
    stream_ops.append("ET")
    stream_bytes = "\n".join(stream_ops).encode("latin-1")

    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
        b"4 0 obj\n<< /Length " + str(len(stream_bytes)).encode("ascii") + b" >>\nstream\n" + stream_bytes + b"\nendstream\nendobj\n",
        b"5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii"))
    return bytes(out)


class TemplatesAndJobsTests(unittest.TestCase):
    def test_extract_profile_docx_and_pdf_confidence(self):
        docx_bytes = _make_sample_docx()
        docx_profile = templates_ai.extract_template_profile(
            "dept_template.docx",
            docx_bytes,
            document_category="proposal",
        )
        self.assertEqual(docx_profile["sourceFormat"], "docx")
        self.assertGreaterEqual(len(docx_profile["headings"]), 4)
        self.assertEqual(docx_profile["headings"][2]["numbering"], "1")
        req_map = {item["key"]: item for item in docx_profile["requiredElements"]}
        self.assertTrue(req_map["cover_page"]["required"])
        self.assertTrue(req_map["abstract"]["required"])
        self.assertEqual(docx_profile["limits"]["statedMaxPages"], 30)
        self.assertEqual(docx_profile["limits"]["statedMinWords"], 4000)

        fmt_map = {item["key"]: item for item in docx_profile["formattingRules"]}
        self.assertEqual(fmt_map["paper_size"]["confidence"], "high")
        self.assertEqual(fmt_map["paper_size"]["expected"], "A4")
        self.assertEqual(fmt_map["body_font"]["expected"], "Times New Roman")

        pdf_bytes = _make_minimal_pdf()
        pdf_profile = templates_ai.extract_template_profile(
            "dept_template.pdf",
            pdf_bytes,
            document_category="final_report",
        )
        self.assertEqual(pdf_profile["sourceFormat"], "pdf")
        pdf_fmt_map = {item["key"]: item for item in pdf_profile["formattingRules"]}
        self.assertEqual(pdf_fmt_map["paper_size"]["confidence"], "low")

    def test_check_document_against_profile_deterministic_and_low_conf_warning(self):
        tpl_bytes = _make_sample_docx(font_name="Times New Roman", font_size_pt=12)
        tpl_profile = templates_ai.extract_template_profile(
            "tpl.docx",
            tpl_bytes,
            document_category="proposal",
        )
        tpl_profile["limits"]["statedMaxPages"] = 50
        tpl_profile["limits"]["statedMinWords"] = 5

        student_bytes = _make_sample_docx(
            include_abstract=False,
            font_name="Arial",
            font_size_pt=11,
            headings=[
                ("2. Literature Review", 1),
                ("1. Introduction", 1),
                ("3. Methods & Approach", 1),
                ("References", 1),
            ],
        )

        vocab = {
            "introduction": np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32),
            "1. introduction": np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32),
            "literature review": np.array([0.0, 1.0, 0.0, 0.0], dtype=np.float32),
            "2. literature review": np.array([0.0, 1.0, 0.0, 0.0], dtype=np.float32),
            "methodology": np.array([0.0, 0.0, 1.0, 0.0], dtype=np.float32),
            "3. methodology": np.array([0.0, 0.0, 1.0, 0.0], dtype=np.float32),
            "methods & approach": np.array([0.0, 0.0, 0.96, 0.28], dtype=np.float32),
            "references": np.array([0.0, 0.0, 0.0, 1.0], dtype=np.float32),
        }

        def fake_encode(texts, use_cache=True):
            rows = []
            for t in texts:
                key = t.strip().lower()
                vec = vocab.get(key, np.array([0.2, 0.2, 0.2, 0.2], dtype=np.float32))
                rows.append(vec / np.linalg.norm(vec))
            return "all-MiniLM-L6-v2", np.vstack(rows)

        mock_llm = ('{"fmt:body_font": "Switch body font to Times New Roman."}', "llama3.2")
        with (
            patch("app.templates_ai.encode_texts", side_effect=fake_encode),
            patch("app.templates_ai.ask", return_value=mock_llm),
        ):
            report = templates_ai.check_document_against_profile(
                "student.docx",
                student_bytes,
                tpl_profile,
                heading_threshold=0.60,
                include_ai_explanations=True,
            )

        by_id = {item["id"]: item for item in report["items"]}
        self.assertEqual(report["overallStatus"], "failed")
        self.assertEqual(by_id["fmt:body_font"]["status"], "fail")
        self.assertEqual(by_id["fmt:body_font"]["suggestion"], "Switch body font to Times New Roman.")
        self.assertEqual(by_id["elem:abstract"]["status"], "fail")
        self.assertTrue(any(item["status"] == "warning" and item["category"] == "structure" for item in report["items"]))

        pdf_profile = templates_ai.extract_template_profile(
            "tpl.pdf",
            _make_minimal_pdf(),
            document_category="proposal",
        )
        pdf_profile["formattingRules"] = [{
            "key": "body_font",
            "label": "Body font family",
            "expected": "Courier",
            "enabled": True,
            "confidence": "low",
        }]
        with (
            patch("app.templates_ai.encode_texts", side_effect=fake_encode),
            patch("app.templates_ai.ask", return_value=('{}', "llama3.2")),
        ):
            low_report = templates_ai.check_document_against_profile(
                "student.docx",
                student_bytes,
                pdf_profile,
                include_ai_explanations=False,
            )
        low_by_id = {item["id"]: item for item in low_report["items"]}
        self.assertEqual(low_by_id["fmt:body_font"]["status"], "warning")

    def test_generic_background_job_dispatch_thread_fallback(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            with (
                patch.object(summarizer, "CACHE_DIR", Path(tmpdir)),
                patch("app.summarizer._can_use_celery", return_value=False),
                patch(
                    "app.summarizer.execute_job_payload",
                    return_value={"overallStatus": "passed", "items": []},
                ),
            ):
                started = summarizer.dispatch_background_job("template_check", {"filename": "a.docx"})
                self.assertEqual(started["jobType"], "template_check")
                self.assertEqual(started["backend"], "thread")

                status_resp = None
                for _ in range(30):
                    status_resp = summarizer.get_summarization_job_status(started["taskId"])
                    if status_resp["status"] == "Completed":
                        break
                    time.sleep(0.05)

        self.assertIsNotNone(status_resp)
        self.assertEqual(status_resp["status"], "Completed")
        self.assertEqual(status_resp["result"]["overallStatus"], "passed")


if __name__ == "__main__":
    unittest.main()

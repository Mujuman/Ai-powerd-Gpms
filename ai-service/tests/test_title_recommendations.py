import os
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError

from app.auth import verify_service_token
from app.main import title_recommendations
from app.titles import (
    TitleRecommendationRequest,
    build_title_recommendation_prompt,
    complete_title_suggestions,
    parse_generated_titles,
)


class TitleRecommendationTests(unittest.TestCase):
    def _sample_request(self):
        return TitleRecommendationRequest(
            projectIdea="AI-based student attendance system",
            problemStatement="Manual attendance is slow and inaccurate",
            generalObjective="Develop an automated attendance system",
            specificObjectives="Automate attendance recording\nGenerate attendance reports",
            projectDescription="Teachers record attendance and review reports",
            technologies="Python, React, MySQL, OpenCV",
            domain="Artificial Intelligence and Education",
        )

    def test_requires_a_configured_and_matching_token(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("AI_SERVICE_TOKEN", None)
            with self.assertRaises(HTTPException) as missing_token:
                verify_service_token("anything")
        self.assertEqual(missing_token.exception.status_code, 503)

        with patch.dict(os.environ, {"AI_SERVICE_TOKEN": "expected"}):
            with self.assertRaises(HTTPException) as invalid_token:
                verify_service_token("wrong")
        self.assertEqual(invalid_token.exception.status_code, 401)

    def test_generates_titles_from_student_preferences_with_ollama(self):
        request = self._sample_request()
        fake_response = (
            "1. Automated Student Attendance Management Platform\n"
            "2. Facial Recognition System for Classroom Attendance\n"
            "3. Machine Learning-Based Attendance Monitoring Tool\n"
            "4. Student Presence Tracking and Reporting Application\n"
            "5. Digital Attendance Verification for University Classes",
            "llama3.2",
        )
        with patch("app.titles.ask", return_value=fake_response) as mock_ask:
            result = title_recommendations(request, "expected")

        mock_ask.assert_called_once()
        self.assertEqual(result["modelName"], "llama3.2")
        self.assertEqual(result["suggestions"], [
            "Automated Student Attendance Management Platform",
            "Facial Recognition System for Classroom Attendance",
            "Machine Learning-Based Attendance Monitoring Tool",
            "Student Presence Tracking and Reporting Application",
            "Digital Attendance Verification for University Classes",
        ])

    def test_parser_removes_duplicate_and_invalid_titles(self):
        self.assertEqual(parse_generated_titles(
            "1. Crop Disease Detection\n"
            "2. crop disease detection\n"
            "3. Tiny\n"
            "4. Smart Irrigation Planning"
        ), ["Crop Disease Detection", "Smart Irrigation Planning"])
        self.assertEqual(parse_generated_titles(
            "1. Crop Disease Detection 2. Smart Irrigation Planning"
        ), ["Crop Disease Detection", "Smart Irrigation Planning"])

    def test_completes_one_model_title_with_distinct_brief_based_suggestions(self):
        request = self._sample_request()
        suggestions = complete_title_suggestions(
            request,
            ["A student attendance management system"],
        )
        self.assertEqual(len(suggestions), 5)
        self.assertEqual(len({title.casefold() for title in suggestions}), 5)
        self.assertEqual(suggestions[0], "A student attendance management system")

    def test_discards_unrelated_model_output_and_uses_project_brief(self):
        request = self._sample_request()
        suggestions = complete_title_suggestions(request, ["Future Embeddings"])
        self.assertEqual(len(suggestions), 5)
        self.assertEqual(suggestions[0], request.project_idea)
        self.assertNotIn("Future Embeddings", suggestions)

    def test_rejects_too_short_preferences(self):
        with self.assertRaises(ValidationError):
            TitleRecommendationRequest(projectIdea="x")

    def test_prompt_preprocesses_numbered_objectives_and_requests_numbered_list(self):
        request = TitleRecommendationRequest(
            projectIdea="Attendance system",
            problemStatement="Manual attendance is inaccurate",
            generalObjective="Automate attendance management",
            specificObjectives="1. Record attendance\n- Generate reports",
            projectDescription="A system for teachers to manage attendance",
            technologies="Python and React",
            domain="Education",
        )
        prompt = build_title_recommendation_prompt(request)
        self.assertIn("Specific Objectives: Record attendance; Generate reports", prompt)
        self.assertIn("numbered list", prompt.lower())


if __name__ == "__main__":
    unittest.main()

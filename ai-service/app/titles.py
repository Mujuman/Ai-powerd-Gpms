import re
from pydantic import BaseModel, Field

from app.llm import ask


class TitleRecommendationRequest(BaseModel):
    project_idea: str = Field(alias="projectIdea", min_length=2, max_length=1000)
    problem_statement: str = Field(alias="problemStatement", min_length=2, max_length=3000)
    general_objective: str = Field(alias="generalObjective", min_length=2, max_length=1000)
    specific_objectives: str = Field(alias="specificObjectives", min_length=2, max_length=3000)
    project_description: str = Field(alias="projectDescription", min_length=2, max_length=5000)
    technologies: str = Field(min_length=2, max_length=1000)
    domain: str = Field(min_length=2, max_length=1000)


def parse_generated_titles(text: str) -> list[str]:
    candidates = re.findall(
        r"(?:^|\s)(?:\d+[.)]|[-*])\s+(.+?)(?=(?:\s+\d+[.)]\s+)|$)",
        text.strip(),
        flags=re.DOTALL,
    )
    if not candidates:
        candidates = re.split(r"[\r\n]+", text)
    titles = []
    seen = set()
    for candidate in candidates:
        title = re.sub(r"^\s*(?:\d+[.)]\s*|[-*]\s*|title\s*:\s*)", "", candidate, flags=re.IGNORECASE)
        title = title.strip().strip("\"'").strip()
        normalized = title.casefold()
        if 8 <= len(title) <= 240 and normalized not in seen:
            seen.add(normalized)
            titles.append(title)
        if len(titles) == 5:
            break
    return titles


def complete_title_suggestions(
    request: TitleRecommendationRequest,
    generated_titles: list[str],
) -> list[str]:
    def compact(value: str, max_length: int) -> str:
        value = re.sub(r"\s+", " ", value).strip(" \t\r\n.,;:")
        if len(value) > max_length:
            value = value[:max_length].rsplit(" ", 1)[0].strip(" \t\r\n.,;:")
        return value

    def meaningful_terms(value: str) -> set[str]:
        generic_terms = {
            "application", "based", "development", "management", "platform",
            "project", "solution", "system", "tool",
        }
        return {
            term for term in re.findall(r"[a-z0-9]+", value.casefold())
            if len(term) >= 4 and term not in generic_terms
        }

    idea = compact(request.project_idea, 90)
    if not idea:
        idea = compact(request.general_objective, 90) or "Student Project"
    concept = re.sub(r"^(?:a|an|the)\s+", "", idea, flags=re.IGNORECASE).strip()
    if not concept:
        concept = idea
    domain = compact(request.domain, 45) or "the stated domain"
    technologies = compact(request.technologies, 45) or "the proposed technologies"
    idea_terms = meaningful_terms(
        " ".join((request.project_idea, request.general_objective, request.specific_objectives))
    )

    suggestions = []
    seen = set()

    def add(title: str) -> None:
        title = compact(title, 240)
        normalized = title.casefold()
        if 8 <= len(title) <= 240 and normalized not in seen:
            seen.add(normalized)
            suggestions.append(title)

    for title in generated_titles:
        title_terms = meaningful_terms(title)
        if not idea_terms or idea_terms.intersection(title_terms):
            add(title)

    for title in (
        idea,
        f"Design and Development of {concept}",
        f"Development and Implementation of {concept}",
        f"{concept} for {domain}",
        f"Development of {concept} Using {technologies}",
        f"A {domain} Approach to {concept}",
        f"Implementation of {concept} for {domain}",
    ):
        add(title)
        if len(suggestions) == 5:
            break

    return suggestions[:5]


def build_title_recommendation_prompt(request: TitleRecommendationRequest) -> str:
    objectives = []
    for line in request.specific_objectives.splitlines():
        objective = re.sub(r"^\s*(?:\d+[.)]|[-*])\s*", "", line).strip()
        if objective:
            objectives.append(objective)
    specific_objectives = "; ".join(objectives)

    return (
        "You are an academic graduation project title recommendation assistant. "
        "Analyze all the following student project information:\n"
        f"Project Idea: {request.project_idea}\n"
        f"Problem Statement: {request.problem_statement}\n"
        f"General Objective: {request.general_objective}\n"
        f"Specific Objectives: {specific_objectives}\n"
        f"Project Description: {request.project_description}\n"
        f"Proposed Technologies: {request.technologies}\n"
        f"Project Domain: {request.domain}\n"
        "Generate five clear, specific, professional graduation project titles.\n"
        "Requirements:\n"
        "1. Reflect the actual project idea.\n"
        "2. Avoid unnecessarily complicated words.\n"
        "3. Do not introduce features not mentioned by the student.\n"
        "4. Do not change the original project scope.\n"
        "5. Return only a numbered list of five suggested titles (1. to 5.), one title per line."
    )


def recommend_project_titles(request: TitleRecommendationRequest) -> dict:
    prompt = build_title_recommendation_prompt(request)
    raw_text, model_name = ask(prompt, max_tokens=256, temperature=0.3)
    suggestions = complete_title_suggestions(request, parse_generated_titles(raw_text))
    return {"modelName": model_name, "suggestions": suggestions}

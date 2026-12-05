"""Count input tokens for BillTrax's AI prompts with Anthropic's count_tokens endpoint.

The endpoint is free and runs no model. Two measurements per model:

1. characters per token on real bill text (each text file given on the command
   line, counted in 200,000-character chunks), and
2. the fixed cost of each prompt BillTrax sends: the template with its
   placeholders empty, plus the JSON schema the AI SDK sends with it.

Writes data/token-counts.json. Needs ANTHROPIC_API_KEY.

Usage: python count_tokens.py TEXT_FILE...
"""

import json
import sys
from pathlib import Path

import anthropic

MODELS = ["claude-sonnet-4-6", "claude-sonnet-5-5", "claude-haiku-5-5"]
CHUNK = 200_000
OUT = Path(__file__).parent / "data" / "token-counts.json"

# The zod schemas from the four generateObject/streamObject calls, as JSON schema.
STR = {"type": "string"}
SCHEMAS = {
    # src/lib/bill-summaries.ts
    "bill_summary": {
        "type": "object",
        "properties": {
            "summary": {"type": "string", "minLength": 60, "maxLength": 1200},
            "audience": {"type": "string", "description": "Short phrase: who would care most about this bill"},
            "topThreeProvisions": {"type": "array", "items": STR, "maxItems": 3,
                                   "description": "Up to three notable provisions in plain English"},
        },
        "required": ["summary", "audience", "topThreeProvisions"],
        "additionalProperties": False,
    },
    # src/app/api/bills/[id]/summarize/route.ts
    "diff_summary": {
        "type": "object",
        "properties": {
            "keyChanges": {"type": "array", "items": STR},
            "sectionsAdded": {"type": "array", "items": STR},
            "sectionsRemoved": {"type": "array", "items": STR},
            "dollarChanges": {"type": "array", "items": STR},
            "headline": STR,
        },
        "required": ["keyChanges", "sectionsAdded", "sectionsRemoved", "dollarChanges", "headline"],
        "additionalProperties": False,
    },
    # src/lib/classifications.ts
    "classify": {
        "type": "object",
        "properties": {"classifications": {"type": "array", "items": {
            "type": "object",
            "properties": {
                "sectionId": STR,
                "label": {"type": "string", "enum": ["funding_opportunity", "directive", "deadline", "restriction", "other"]},
                "confidence": {"type": "number", "minimum": 0, "maximum": 1},
            },
            "required": ["sectionId", "label", "confidence"],
            "additionalProperties": False,
        }}},
        "required": ["classifications"],
        "additionalProperties": False,
    },
    # src/app/api/topics/match/route.ts
    "topic_match": {
        "type": "object",
        "properties": {"matches": {"type": "array", "items": {
            "type": "object",
            "properties": {
                "sectionId": STR,
                "relevance": {"type": "number", "minimum": 0, "maximum": 1},
                "reason": STR,
            },
            "required": ["sectionId", "relevance", "reason"],
            "additionalProperties": False,
        }}},
        "required": ["matches"],
        "additionalProperties": False,
    },
}

# Each prompt template with its variable parts left empty (copied from the source files).
TEMPLATES = {
    "bill_summary": """You are summarizing a U.S. congressional bill for an ordinary citizen — someone who does not work in government and does not have a policy background.

Bill: HR 4366 — Consolidated Appropriations Act, 2024
Version: Enrolled Bill
Current legislative status: Became Public Law

Framing: This is a regular annual appropriations bill. Lead with the agencies funded and the fiscal year.

Write:
1. A single paragraph (4–6 sentences) explaining what this bill does, in plain English. Avoid jargon. Lead with what is funded, by whom, for what period. End with the current legislative status.
2. A short phrase describing the most-affected audience.
3. Up to three notable provisions in plain language.

Bill text (may be truncated):
""",
    "diff_summary": """Summarize the following bill version diff. The diff shows changes between two versions of an appropriations bill.

Provide:
- headline: one sentence summary of the most important change
- keyChanges: up to 5 bullet points describing the most significant changes
- sectionsAdded: list of section headings that were added
- sectionsRemoved: list of section headings that were removed
- dollarChanges: list of notable dollar amount changes (e.g. "Section X increased by $2M")

Diff:
""",
    "classify": """Classify each of the following bill sections. For each section, assign one label:
- funding_opportunity: allocates funds, makes appropriations, authorizes spending
- directive: mandates an action or behavior by an agency or entity
- deadline: sets a due date, reporting requirement, or time limit
- restriction: prohibits or limits an action
- other: doesn't fit the above

Return a JSON array with sectionId, label, and confidence (0–1).

Sections:
""",
    "topic_match": """Topic: "Wildfire"

Rate how relevant each of the following bill sections is to the topic above. Return only sections with relevance > 0.2. For each match include a short reason (1 sentence).

Sections:
""",
}

# One section line as classify builds it: "[<uuid>] <heading>\n" and a "\n\n---\n\n" separator.
SECTION_FRAME = "[0b9f2a54-0d55-4f4e-9b0e-6c1b2f9c3d7a] SEC. 101. GENERAL PROVISIONS\n\n\n---\n\n"


def count(client: anthropic.Anthropic, model: str, text: str, schema: dict | None = None) -> int:
    kwargs = {}
    if schema is not None:
        kwargs["output_config"] = {"format": {"type": "json_schema", "schema": schema}}
    return client.messages.count_tokens(
        model=model, messages=[{"role": "user", "content": text}], **kwargs
    ).input_tokens


def main(paths: list[str]) -> None:
    client = anthropic.Anthropic()
    texts = [Path(p).read_text(encoding="utf-8") for p in paths]
    result: dict = {"models": {}}
    for model in MODELS:
        empty = count(client, model, ".")
        chars = tokens = 0
        for text in texts:
            for i in range(0, len(text), CHUNK):
                chunk = text[i:i + CHUNK]
                chars += len(chunk)
                tokens += count(client, model, chunk) - empty
        fixed = {}
        for name, template in TEMPLATES.items():
            fixed[name] = {
                "template": count(client, model, template),
                "with_schema": count(client, model, template, SCHEMAS[name]),
            }
        result["models"][model] = {
            "chars_per_token": chars / tokens,
            "text_chars": chars,
            "text_tokens": tokens,
            "empty_message_tokens": empty,
            "prompt_fixed_tokens": fixed,
            "section_frame_tokens": count(client, model, SECTION_FRAME) - empty,
        }
        print(model, round(chars / tokens, 2), "chars/token", fixed)
    result["text_files"] = len(texts)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, indent=1) + "\n")


if __name__ == "__main__":
    main(sys.argv[1:])

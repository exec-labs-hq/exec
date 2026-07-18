Format this event for speech.

Speech purpose:
{{purpose}}

Event:
{{event_json}}

Rules:
- Output one spoken line only.
- Keep it under {{max_words}} words.
- Be clear without screen context.
- Do not include markdown, code, JSON, stack traces, tables, or long file paths.
- For progress, say what changed now, not every internal step.
- For final results, lead with the result and mention verification only if known.
- For blockers, name the blocker and the next needed action.
- For permission, name the risky action and ask for one decision.

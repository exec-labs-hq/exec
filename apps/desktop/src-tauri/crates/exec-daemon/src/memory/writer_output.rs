//! Strict, bounded lesson-writer output parsing.

use exec_memory_protocol::{AgentDecision, DraftedLesson, MemoryScopeKind, RawDraft, WriterError};
use serde::Deserialize;
use serde_json::Value;

pub const MAX_OUTPUT_BYTES: u64 = 16 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WriterOutput {
    lesson: Option<LessonOutput>,
    evidence_event_ids: Vec<String>,
    decision: Option<AgentDecision>,
    reason: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LessonOutput {
    title: String,
    lines: Vec<String>,
    labels: Vec<String>,
    applies_when: Option<String>,
}

pub fn parse_output(
    bytes: &[u8],
    story: &Value,
    harness_id: &str,
) -> Result<DraftedLesson, WriterError> {
    if bytes.len() > MAX_OUTPUT_BYTES as usize {
        return Err(WriterError::BadOutput("writer answer is too large".into()));
    }
    let payload = clean_json_bytes(bytes);
    let output: WriterOutput = serde_json::from_slice(payload)
        .map_err(|error| WriterError::BadOutput(format!("writer answer is not valid: {error}")))?;
    let lesson = match output.lesson {
        Some(lesson) => {
            if !(1..=10).contains(&lesson.lines.len()) || !(2..=4).contains(&lesson.labels.len()) {
                return Err(WriterError::BadOutput(
                    "lesson must have 1-10 lines and 2-4 labels".into(),
                ));
            }
            let (scope_kind, scope_id) = scope_from_story(story)?;
            Some(RawDraft {
                title: lesson.title,
                lines: lesson.lines,
                labels: lesson.labels,
                applies_when: lesson.applies_when,
                refs: vec![],
                scope_kind,
                scope_id,
            })
        }
        None => None,
    };
    let allowed = story_event_ids(story);
    let evidence_ok = lesson.is_none()
        || (!output.evidence_event_ids.is_empty()
            && output
                .evidence_event_ids
                .iter()
                .all(|id| allowed.iter().any(|known| known == id)));
    if !evidence_ok {
        return Err(WriterError::BadOutput(
            "lesson evidence must name events in this story".into(),
        ));
    }
    Ok(DraftedLesson {
        lesson,
        evidence_event_ids: output.evidence_event_ids,
        decision: output.decision,
        reason: output.reason,
        writer_harness_id: harness_id.into(),
    })
}

fn scope_from_story(story: &Value) -> Result<(MemoryScopeKind, Option<String>), WriterError> {
    let scope_kind =
        serde_json::from_value(story.get("scope_kind").cloned().unwrap_or(Value::Null))
            .map_err(|_| WriterError::BadOutput("story has no valid scope".into()))?;
    let scope_id = story
        .get("scope_id")
        .and_then(Value::as_str)
        .map(str::to_owned);
    if scope_kind == MemoryScopeKind::Project && scope_id.is_none() {
        return Err(WriterError::BadOutput(
            "project story has no project scope".into(),
        ));
    }
    Ok((scope_kind, scope_id))
}

fn story_event_ids(story: &Value) -> Vec<&str> {
    story
        .get("events")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|event| event.get("id").and_then(Value::as_str))
        .collect()
}

fn clean_json_bytes(bytes: &[u8]) -> &[u8] {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return bytes;
    };
    let trimmed = text.trim();
    if let (Some(start), Some(end)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if start <= end {
            return &trimmed.as_bytes()[start..=end];
        }
    }
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_a_lesson_with_unknown_evidence() {
        let story = serde_json::json!({
            "scope_kind": "project", "scope_id": "p1", "events": [{ "id": "e1" }]
        });
        let bytes = br#"{"lesson":{"title":"Verify build","lines":["Run test."],"labels":["test","build"],"applies_when":null},"evidence_event_ids":["other"],"decision":null,"reason":"x"}"#;
        let error = parse_output(bytes, &story, "codex").unwrap_err();
        assert!(matches!(error, WriterError::BadOutput(message) if message.contains("evidence")));
    }

    #[test]
    fn refuses_a_lesson_without_evidence() {
        let story = serde_json::json!({
            "scope_kind": "project", "scope_id": "p1", "events": [{ "id": "e1" }]
        });
        let bytes = br#"{"lesson":{"title":"Verify build","lines":["Run test."],"labels":["test","build"],"applies_when":null},"evidence_event_ids":[],"decision":null,"reason":"x"}"#;
        let error = parse_output(bytes, &story, "codex").unwrap_err();
        assert!(matches!(error, WriterError::BadOutput(message) if message.contains("evidence")));
    }

    #[test]
    fn explicit_no_lesson_is_not_an_evidence_error() {
        let story = serde_json::json!({ "scope_kind": "project", "scope_id": "p1", "events": [] });
        let bytes = br#"{"lesson":null,"evidence_event_ids":[],"decision":null,"reason":"Nothing reusable"}"#;
        assert!(parse_output(bytes, &story, "codex")
            .unwrap()
            .lesson
            .is_none());
    }

    #[test]
    fn accepts_a_bounded_json_answer_with_story_evidence() {
        let story = serde_json::json!({
            "scope_kind": "project", "scope_id": "p1", "events": [{ "id": "e1" }]
        });
        let answer = br#"{"lesson":{"title":"Verify build","lines":["Run test."],"labels":["test","build"],"applies_when":"after changing build config"},"evidence_event_ids":["e1"],"decision":{"action":"new","target_id":null},"reason":"Reusable fix"}"#;
        let drafted = parse_output(answer, &story, "claude_code").unwrap();
        assert_eq!(drafted.evidence_event_ids, ["e1"]);
        assert_eq!(drafted.lesson.unwrap().scope_id.as_deref(), Some("p1"));
        assert_eq!(drafted.writer_harness_id, "claude_code");
    }

    #[test]
    fn rejects_an_oversized_text_answer_before_parsing() {
        let story = serde_json::json!({"scope_kind": "user_global", "events": []});
        let bytes = vec![b'x'; MAX_OUTPUT_BYTES as usize + 1];
        let error = parse_output(&bytes, &story, "claude_code").unwrap_err();
        assert!(matches!(error, WriterError::BadOutput(message) if message.contains("too large")));
    }

    #[test]
    fn parses_json_wrapped_in_markdown_code_fence() {
        let story = serde_json::json!({
            "scope_kind": "project", "scope_id": "p1", "events": [{ "id": "e1" }]
        });
        let answer = b"Here is the structured lesson:\n```json\n{\"lesson\":{\"title\":\"Verify build\",\"lines\":[\"Run test.\"],\"labels\":[\"test\",\"build\"],\"applies_when\":\"after changing build config\"},\"evidence_event_ids\":[\"e1\"],\"decision\":{\"action\":\"new\",\"target_id\":null},\"reason\":\"Reusable fix\"}\n```\nHope it helps!";
        let drafted = parse_output(answer, &story, "claude_code").unwrap();
        assert_eq!(drafted.evidence_event_ids, ["e1"]);
        assert_eq!(drafted.lesson.unwrap().title, "Verify build");
    }
}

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
    let (output, answer_bytes) = first_answer(bytes)
        .map_err(|error| WriterError::BadOutput(format!("writer answer is not valid: {error}")))?;
    // The limit is on the answer itself. A terminal agent's banner or chatter
    // around a small answer is bounded by the runner, not by this check.
    if answer_bytes > MAX_OUTPUT_BYTES as usize {
        return Err(WriterError::BadOutput("writer answer is too large".into()));
    }
    let lesson = match output.lesson {
        Some(lesson) => {
            let lines = super::writer_format::normalize(lesson.lines);
            let nonblank_lines = lines
                .iter()
                .flat_map(|line| line.lines())
                .filter(|line| !line.trim().is_empty())
                .count();
            if !(1..=12).contains(&nonblank_lines) || !(2..=4).contains(&lesson.labels.len()) {
                return Err(WriterError::BadOutput(
                    "lesson must have 1-12 nonblank lines and 2-4 labels".into(),
                ));
            }
            let (scope_kind, scope_id) = scope_from_story(story)?;
            Some(RawDraft {
                title: lesson.title,
                lines,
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

/// The first JSON object in the agent's text that is a complete answer.
///
/// Agents wrap the answer in chatter, code fences, or a second object, so the
/// text is scanned for an opening brace and each one is tried in turn. A
/// stricter reading (the whole text must be the object) would send correct
/// answers back for repair; a looser one (first brace to last brace) breaks on
/// any trailing braces. The error reported is the first attempt's, which is
/// the one about the object the agent most plausibly meant.
fn first_answer(bytes: &[u8]) -> Result<(WriterOutput, usize), serde_json::Error> {
    // Bounds the work on text with many braces; an answer is near the start.
    const MAX_START_POSITIONS: usize = 64;
    let mut first_error = None;
    for (position, _) in bytes
        .iter()
        .enumerate()
        .filter(|(_, byte)| **byte == b'{')
        .take(MAX_START_POSITIONS)
    {
        let mut stream =
            serde_json::Deserializer::from_slice(&bytes[position..]).into_iter::<WriterOutput>();
        match stream.next() {
            Some(Ok(output)) => return Ok((output, stream.byte_offset())),
            Some(Err(error)) => {
                first_error.get_or_insert(error);
            }
            None => {}
        }
    }
    match first_error {
        Some(error) => Err(error),
        // No object at all: let serde produce its standard message.
        None => serde_json::from_slice::<WriterOutput>(bytes).map(|output| (output, bytes.len())),
    }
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
    fn rejects_an_oversized_answer() {
        let story = serde_json::json!({"scope_kind": "user_global", "events": []});
        let reason = "x".repeat(MAX_OUTPUT_BYTES as usize);
        let answer = format!(
            r#"{{"lesson":null,"evidence_event_ids":[],"decision":null,"reason":"{reason}"}}"#
        );
        let error = parse_output(answer.as_bytes(), &story, "claude_code").unwrap_err();
        assert!(matches!(error, WriterError::BadOutput(message) if message.contains("too large")));
    }

    #[test]
    fn a_long_banner_around_a_small_answer_is_not_too_large() {
        let story = serde_json::json!({"scope_kind": "user_global", "events": []});
        let banner = "agent starting up\n".repeat(2_000);
        let text = format!(
            r#"{banner}{{"lesson":null,"evidence_event_ids":[],"decision":null,"reason":"x"}}"#
        );
        assert!(text.len() > MAX_OUTPUT_BYTES as usize);
        assert!(parse_output(text.as_bytes(), &story, "agent").is_ok());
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

    const ANSWER: &str = r#"{"lesson":null,"evidence_event_ids":[],"decision":null,"reason":"x"}"#;

    fn story() -> Value {
        serde_json::json!({ "scope_kind": "project", "scope_id": "p1", "events": [] })
    }

    #[test]
    fn reads_the_answer_when_text_with_braces_follows_it() {
        for text in [
            format!("{ANSWER}\n{{\"type\":\"result\"}}"),
            format!("{ANSWER}\nDone {{ok}}."),
            format!("Here you go {{as asked}}:\n{ANSWER}"),
            format!("```json\n{ANSWER}\n```"),
        ] {
            assert!(
                parse_output(text.as_bytes(), &story(), "agent").is_ok(),
                "{text}"
            );
        }
    }

    #[test]
    fn reports_text_with_no_answer_as_a_bad_answer() {
        for text in ["no json here", "{\"unrelated\":true}", "{ unclosed"] {
            assert!(
                matches!(
                    parse_output(text.as_bytes(), &story(), "agent"),
                    Err(WriterError::BadOutput(_))
                ),
                "{text}"
            );
        }
    }
}

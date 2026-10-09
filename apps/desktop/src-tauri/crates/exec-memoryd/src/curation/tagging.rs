//! L2 code pre-tags and bounded event-role classifier batches.

use std::collections::BTreeSet;

use exec_memory_protocol::{errors::MemoryProtocolError, JudgeAnswers, JudgeRequest};
use rusqlite::{params, Connection};
use serde_json::json;

use crate::judge::{rubrics, thresholds::EVENTS_PER_CALL};

use super::story::{window_indices, StoryEvent};

// Source-read limits are intentionally larger than the 20-event story pack so
// recent failure/fix evidence can still compete with the chat opening. They are
// a hard per-trajectory bound: L2 and L3 never materialize an unbounded chat.
const SOURCE_HEAD_EVENTS: usize = 100;
const SOURCE_TAIL_EVENTS: usize = 100;

/// Applies obvious roles locally then returns the next at-most-16 event batch.
pub fn next_request(
    conn: &mut Connection,
    trajectory_id: &str,
    model: &str,
) -> Result<Option<JudgeRequest>, MemoryProtocolError> {
    let events = load_events(conn, trajectory_id)?;
    let window = window_indices(&events);
    pretag(conn, &events, &window)?;
    let events = load_events(conn, trajectory_id)?;
    let pending = window
        .into_iter()
        .filter_map(|index| events.get(index))
        .filter(|event| event.story_role.is_none())
        .take(EVENTS_PER_CALL)
        .map(|event| {
            (
                event.id.clone(),
                event.content_redacted.clone().unwrap_or_default(),
            )
        })
        .collect::<Vec<_>>();
    if pending.is_empty() {
        return Ok(None);
    }
    Ok(Some(rubrics::event_roles(
        json!({ "trajectory_id": trajectory_id }),
        &pending,
        model,
    )))
}

/// Commits only labels that belong to the static rubric. An omitted or malformed
/// answer remains untagged and is safely retried with the job.
pub fn record_answers(
    conn: &mut Connection,
    trajectory_id: &str,
    answers: &JudgeAnswers,
) -> Result<(), MemoryProtocolError> {
    let events = load_events(conn, trajectory_id)?;
    let window = window_indices(&events);
    let pending = window
        .into_iter()
        .filter_map(|index| events.get(index))
        .filter(|event| event.story_role.is_none())
        .take(EVENTS_PER_CALL)
        .map(|event| event.id.clone())
        .collect::<Vec<_>>();
    for id in pending {
        let key = format!("e{id}");
        let Some(role) = answers
            .answers
            .get(&key)
            .and_then(|answer| answer.choice.as_deref())
        else {
            continue;
        };
        if rubrics::EVENT_ROLE_LABELS.contains(&role) {
            conn.execute(
                "UPDATE trajectory_events SET story_role = ?1, story_role_source = 'jev'
                 WHERE id = ?2 AND trajectory_id = ?3 AND story_role IS NULL",
                params![role, id, trajectory_id],
            )
            .map_err(internal)?;
        }
    }
    Ok(())
}

pub fn load_events(
    conn: &Connection,
    trajectory_id: &str,
) -> Result<Vec<StoryEvent>, MemoryProtocolError> {
    let mut events = event_slice(conn, trajectory_id, SOURCE_HEAD_EVENTS, false)?;
    let mut tail = event_slice(conn, trajectory_id, SOURCE_TAIL_EVENTS, true)?;
    tail.reverse();

    let mut seen = events
        .iter()
        .map(|event| event.id.clone())
        .collect::<BTreeSet<_>>();
    events.extend(
        tail.into_iter()
            .filter(|event| seen.insert(event.id.clone())),
    );
    Ok(events)
}

fn event_slice(
    conn: &Connection,
    trajectory_id: &str,
    limit: usize,
    descending: bool,
) -> Result<Vec<StoryEvent>, MemoryProtocolError> {
    let query = if descending {
        "SELECT id, role, tool_name, content_redacted, story_role FROM trajectory_events
         WHERE trajectory_id = ?1 AND is_active = 1 ORDER BY sequence DESC, id DESC LIMIT ?2"
    } else {
        "SELECT id, role, tool_name, content_redacted, story_role FROM trajectory_events
         WHERE trajectory_id = ?1 AND is_active = 1 ORDER BY sequence ASC, id ASC LIMIT ?2"
    };
    let mut statement = conn.prepare(query).map_err(internal)?;
    let events = statement
        .query_map((trajectory_id, limit), |row| {
            Ok(StoryEvent {
                id: row.get(0)?,
                role: row.get(1)?,
                tool_name: row.get(2)?,
                content_redacted: row.get(3)?,
                story_role: row.get(4)?,
            })
        })
        .map_err(internal)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(internal)?;
    Ok(events)
}

fn pretag(
    conn: &mut Connection,
    events: &[StoryEvent],
    window: &[usize],
) -> Result<(), MemoryProtocolError> {
    for index in window {
        let Some(event) = events.get(*index) else {
            continue;
        };
        if event.story_role.is_some() {
            continue;
        }
        let Some(role) = obvious_role(event) else {
            continue;
        };
        conn.execute(
            "UPDATE trajectory_events SET story_role = ?1, story_role_source = 'code'
             WHERE id = ?2 AND story_role IS NULL",
            params![role, event.id],
        )
        .map_err(internal)?;
    }
    Ok(())
}

fn obvious_role(event: &StoryEvent) -> Option<&'static str> {
    let text = event.content_redacted.as_deref()?.to_lowercase();
    // A person's correction often names the failure or suggests a retry. Its
    // role must survive those generic keywords so confidence counts it once.
    if event.role.as_deref() == Some("user") && is_correction(&text) {
        Some("user_correction")
    } else if ["error", "failed", "panic", "exception"]
        .iter()
        .any(|word| text.contains(word))
    {
        Some("error")
    } else if ["retry", "try again", "rerun"]
        .iter()
        .any(|word| text.contains(word))
    {
        Some("retry")
    } else if ["fixed", "resolved", "workaround"]
        .iter()
        .any(|word| text.contains(word))
    {
        Some("fix")
    } else if ["verified", "tests passed", "verification"]
        .iter()
        .any(|word| text.contains(word))
    {
        Some("verification")
    } else {
        None
    }
}

/// Whole words only: `no` inside "know" or "now" is not a correction. This is
/// deliberately stricter than the queue-admission filter, whose job is only to
/// let a possible lesson through, not to count one.
fn is_correction(lowercase_text: &str) -> bool {
    lowercase_text
        .split(|c: char| !c.is_alphanumeric())
        .any(|word| matches!(word, "no" | "instead" | "wrong" | "actually"))
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(text: &str) -> StoryEvent {
        StoryEvent {
            id: "e".into(),
            role: Some("user".into()),
            tool_name: None,
            content_redacted: Some(text.into()),
            story_role: None,
        }
    }

    #[test]
    fn a_word_that_merely_contains_no_is_not_a_correction() {
        for text in [
            "I know how this works now",
            "Please note the cannon fix",
            "Nothing else",
        ] {
            assert_eq!(obvious_role(&user(text)), None, "{text:?}");
        }
    }

    #[test]
    fn a_real_correction_is_still_recognised() {
        for text in [
            "No, use pnpm",
            "Do it differently, actually",
            "that is wrong",
            "Use X instead.",
        ] {
            assert_eq!(
                obvious_role(&user(text)),
                Some("user_correction"),
                "{text:?}"
            );
        }
    }
}

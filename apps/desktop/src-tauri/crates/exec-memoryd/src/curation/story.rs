//! Redacted, bounded story packs constructed after L2 event tagging.

use std::collections::BTreeSet;

use serde_json::{json, Value};

const MAX_EVENTS: usize = 20;
const MAX_TEXT_BYTES: usize = 6_000;
const WINDOW_RADIUS: usize = 2;

#[derive(Debug, Clone)]
pub struct StoryEvent {
    pub id: String,
    pub role: Option<String>,
    pub tool_name: Option<String>,
    pub content_redacted: Option<String>,
    pub story_role: Option<String>,
}

pub fn build_story(events: &[StoryEvent]) -> Value {
    let selected = window_indices(events);
    let mut used = 0;
    let events = selected
        .into_iter()
        .filter_map(|index| events.get(index))
        .map(|event| {
            let remaining = MAX_TEXT_BYTES.saturating_sub(used);
            let text = clip_bytes(
                event.content_redacted.as_deref().unwrap_or_default(),
                remaining,
            );
            used += text.len();
            json!({
                "id": event.id,
                "role": event.role,
                "story_role": event.story_role,
                "tool": event.tool_name,
                "text": text,
            })
        })
        .collect::<Vec<_>>();
    json!({ "events": events })
}

/// The bounded event set the L2 classifier may see. Its input is already a
/// chronological head/tail source window; pivotal events and their local
/// context therefore remain deterministic without scanning the full chat.
pub fn window_indices(events: &[StoryEvent]) -> Vec<usize> {
    let mut priority = BTreeSet::new();
    for (index, event) in events.iter().enumerate() {
        if is_failure(event) {
            priority.insert(index);
            if let Some(success) = events
                .iter()
                .enumerate()
                .skip(index + 1)
                .find_map(|(next, item)| is_success(item).then_some(next))
            {
                priority.insert(success);
            }
        }
    }
    for (index, event) in events.iter().enumerate() {
        if is_pivotal(event) {
            priority.insert(index);
        }
    }
    if priority.is_empty() {
        priority.extend(0..events.len().min(MAX_EVENTS));
    }

    let mut chosen = BTreeSet::new();
    for index in priority {
        for nearby in index.saturating_sub(WINDOW_RADIUS)
            ..=(index + WINDOW_RADIUS).min(events.len().saturating_sub(1))
        {
            if chosen.len() == MAX_EVENTS {
                break;
            }
            chosen.insert(nearby);
        }
        if chosen.len() == MAX_EVENTS {
            break;
        }
    }
    chosen.into_iter().collect()
}

fn is_pivotal(event: &StoryEvent) -> bool {
    event
        .story_role
        .as_deref()
        .is_some_and(|role| role != "routine")
        || is_failure(event)
        || is_success(event)
}

fn is_failure(event: &StoryEvent) -> bool {
    matches!(event.story_role.as_deref(), Some("error" | "dead_end"))
        || contains_any(event, &["error", "failed", "failure", "panic", "exception"])
}

fn is_success(event: &StoryEvent) -> bool {
    matches!(event.story_role.as_deref(), Some("fix" | "verification"))
        || contains_any(
            event,
            &["fixed", "resolved", "passed", "verified", "success"],
        )
}

fn contains_any(event: &StoryEvent, needles: &[&str]) -> bool {
    let text = event
        .content_redacted
        .as_deref()
        .unwrap_or_default()
        .to_lowercase();
    needles.iter().any(|needle| text.contains(needle))
}

fn clip_bytes(text: &str, remaining: usize) -> &str {
    let end = text
        .char_indices()
        .scan(0usize, |bytes, (index, character)| {
            *bytes += character.len_utf8();
            Some((*bytes <= remaining).then_some(index + character.len_utf8()))
        })
        .flatten()
        .last()
        .unwrap_or(0);
    &text[..end]
}

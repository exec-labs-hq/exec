//! Free, deterministic signal filter for background curation.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilterEvent {
    pub id: String,
    pub role: Option<String>,
    pub tool_name: Option<String>,
    pub content: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FilterResult {
    Skip(&'static str),
    Points(i64),
}

const MIN_EVENTS: usize = 6;
const MIN_VISIBLE_EVENTS: usize = 3;
const MIN_POINTS: i64 = 2;
/// A person asking for something to be kept needs only the ask and an answer.
const MIN_VISIBLE_EVENTS_WHEN_ASKED: usize = 2;

pub fn evaluate(events: &[FilterEvent]) -> FilterResult {
    let asked = user_instructions(events);
    if events.len() < MIN_EVENTS && asked == 0 {
        return FilterResult::Skip("too_small");
    }
    if !events
        .iter()
        .any(|event| event.role.as_deref() == Some("user"))
    {
        return FilterResult::Skip("no_user_message");
    }
    if events
        .iter()
        .filter(|event| {
            event
                .content
                .as_deref()
                .is_some_and(|text| !text.trim().is_empty())
        })
        .count()
        < if asked > 0 {
            MIN_VISIBLE_EVENTS_WHEN_ASKED
        } else {
            MIN_VISIBLE_EVENTS
        }
    {
        return FilterResult::Skip("not_enough_visible_events");
    }

    let mut points = 0;
    points += asked * 2;
    points += failed_then_succeeded(events) * 2;
    points += user_corrections(events) * 2;
    points += repeated_tools_with_failures(events);
    points += agent_successes(events);
    points -= successful_memory_remembers(events) * 2;

    if points >= MIN_POINTS {
        FilterResult::Points(points)
    } else {
        FilterResult::Skip("insufficient_signal")
    }
}

pub fn signals_failure(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("error:") || lower.contains("failed") || lower.contains("exit code 1")
}

pub fn signals_explicit_success(text: &str) -> bool {
    text.to_lowercase().lines().map(str::trim).any(|line| {
        line == "ok"
            || line == "success"
            || line == "passed"
            || line.contains("exit code 0")
            || line.contains("exit status: 0")
            || line.contains("completed successfully")
    })
}

pub fn truncate_str(text: &str, maximum: usize) -> &str {
    let end = text
        .char_indices()
        .nth(maximum)
        .map(|(index, _)| index)
        .unwrap_or(text.len());
    &text[..end]
}

fn failed_then_succeeded(events: &[FilterEvent]) -> i64 {
    let mut failed_tool = None;
    for event in events {
        let Some(text) = event.content.as_deref() else {
            continue;
        };
        if signals_failure(text) {
            failed_tool = event.tool_name.as_deref();
        } else if failed_tool.is_some()
            && failed_tool == event.tool_name.as_deref()
            && signals_explicit_success(text)
        {
            return 1;
        }
    }
    0
}

fn user_corrections(events: &[FilterEvent]) -> i64 {
    events
        .windows(2)
        .filter(|pair| {
            let [previous, event] = pair else {
                return false;
            };
            previous.role.as_deref().is_some_and(is_agent_role)
                && event.role.as_deref() == Some("user")
                && event.content.as_deref().is_some_and(is_correction)
        })
        .count() as i64
}

fn repeated_tools_with_failures(events: &[FilterEvent]) -> i64 {
    let mut tools = std::collections::BTreeMap::<&str, (usize, bool)>::new();
    for event in events {
        let Some(tool) = event.tool_name.as_deref() else {
            continue;
        };
        let entry = tools.entry(tool).or_default();
        entry.0 += 1;
        entry.1 |= event.content.as_deref().is_some_and(signals_failure);
    }
    tools
        .values()
        .any(|(calls, saw_failure)| *calls >= 3 && *saw_failure) as i64
}

fn agent_successes(events: &[FilterEvent]) -> i64 {
    events.iter().any(|event| {
        event.role.as_deref().is_some_and(is_agent_role)
            && event.content.as_deref().is_some_and(|text| {
                let text = text.to_lowercase();
                text.contains("outcome=success") || text.contains("outcome: success")
            })
    }) as i64
}

fn successful_memory_remembers(events: &[FilterEvent]) -> i64 {
    events
        .iter()
        .filter(|event| {
            event.tool_name.as_deref() == Some("memory_remember")
                && event
                    .content
                    .as_deref()
                    .is_some_and(signals_explicit_success)
        })
        .count() as i64
}

/// Messages where the person states something to keep. The ask is the strongest signal a
/// chat can carry and costs nothing to detect, so it never waits for a failure or a retry.
fn user_instructions(events: &[FilterEvent]) -> i64 {
    events
        .iter()
        .filter(|event| {
            event.role.as_deref() == Some("user")
                && event.content.as_deref().is_some_and(is_instruction)
        })
        .count()
        .min(1) as i64
}

fn is_instruction(text: &str) -> bool {
    let text = text.to_lowercase();
    [
        "remember",
        "from now on",
        "going forward",
        "next time",
        "in the future",
        "for future",
        "don't forget",
        "always ",
        "never ",
    ]
    .iter()
    .any(|cue| text.contains(cue))
}

fn is_agent_role(role: &str) -> bool {
    matches!(role, "agent" | "assistant")
}

fn is_correction(text: &str) -> bool {
    let text = text.trim().to_lowercase();
    [
        "no", "not that", "instead", "don't", "actually", "wrong", "use ",
    ]
    .iter()
    .any(|phrase| text.starts_with(phrase) || text.contains(phrase))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(role: &str, tool: Option<&str>, content: &str) -> FilterEvent {
        FilterEvent {
            id: content.into(),
            role: Some(role.into()),
            tool_name: tool.map(str::to_string),
            content: Some(content.into()),
        }
    }

    #[test]
    fn scores_a_failure_fixed_by_the_same_tool() {
        let events = vec![
            event("user", None, "please fix this"),
            event("agent", None, "working"),
            event("tool", Some("cargo"), "error: failed"),
            event("agent", None, "retrying"),
            event("tool", Some("cargo"), "passed"),
            event("agent", None, "done"),
        ];
        assert_eq!(evaluate(&events), FilterResult::Points(2));
    }

    #[test]
    fn a_short_chat_where_the_person_asks_to_remember_passes() {
        let events = vec![
            event("user", None, "Remember that we use pnpm here"),
            event("agent", None, "Noted"),
        ];
        assert_eq!(evaluate(&events), FilterResult::Points(2));
    }

    #[test]
    fn a_short_chat_without_an_ask_is_still_too_small() {
        let events = vec![event("user", None, "hello"), event("agent", None, "hi")];
        assert_eq!(evaluate(&events), FilterResult::Skip("too_small"));
    }

    #[test]
    fn an_ask_the_agent_already_saved_does_not_queue_a_duplicate() {
        let events = vec![
            event("user", None, "Always run clippy before committing"),
            event("tool", Some("memory_remember"), "success"),
            event("agent", None, "Saved"),
        ];
        assert_eq!(evaluate(&events), FilterResult::Skip("insufficient_signal"));
    }
}

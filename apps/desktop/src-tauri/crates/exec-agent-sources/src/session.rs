//! Accumulates the events of one session while a parser walks its source.
//!
//! Parsers say what happened (`user`, `assistant`, `tool_use`, `tool_result`); the builder
//! owns everything that must be identical across agents: event keys, ordering, time
//! bounds, the title and the workspace.

use crate::contracts::{NormalizedEvent, NormalizedTrajectory};
use crate::coverage::SourceCoverage;
use crate::values::truncate_chars;

const MAX_TITLE_CHARS: usize = 80;

/// Context an agent injects into the conversation, written as if the user said it.
const INJECTED_PREFIXES: [&str; 1] = ["<system-reminder>"];

pub struct SessionBuilder {
    harness_id: &'static str,
    session_id: String,
    default_title: String,
    explicit_title: Option<String>,
    prompt_title: Option<String>,
    default_time: i64,
    started_at: i64,
    ended_at: Option<i64>,
    events: Vec<NormalizedEvent>,
    workspace: Vec<String>,
}

impl SessionBuilder {
    pub fn new(harness_id: &'static str, display_name: &str, session_id: &str) -> Self {
        Self {
            harness_id,
            session_id: session_id.to_string(),
            default_title: format!("{display_name} session {session_id}"),
            explicit_title: None,
            prompt_title: None,
            default_time: 0,
            started_at: 0,
            ended_at: None,
            events: Vec::new(),
            workspace: Vec::new(),
        }
    }

    /// Time given to an event whose record carries none, for formats without timestamps.
    pub fn default_time(mut self, millis: i64) -> Self {
        self.default_time = millis;
        self
    }

    /// A title the agent itself chose. It wins over one derived from the first prompt.
    pub fn title(&mut self, title: &str) {
        let title = title.trim();
        if !title.is_empty() {
            self.explicit_title = Some(truncate_chars(title, MAX_TITLE_CHARS));
        }
    }

    /// A folder the session worked in. The first one added is the project hint.
    pub fn workspace(&mut self, path: &str) {
        let path = path.trim();
        if !path.is_empty() && !self.workspace.iter().any(|known| known == path) {
            self.workspace.push(path.to_string());
        }
    }

    pub fn has_workspace(&self) -> bool {
        !self.workspace.is_empty()
    }

    pub fn user(&mut self, key: &str, at: i64, text: &str) {
        let text = text.trim();
        if text.is_empty()
            || INJECTED_PREFIXES
                .iter()
                .any(|prefix| text.starts_with(prefix))
        {
            return;
        }
        if self.prompt_title.is_none() {
            let first_line = text.lines().next().unwrap_or("").trim();
            self.prompt_title = Some(truncate_chars(first_line, MAX_TITLE_CHARS));
        }
        self.push(key, at, "user", Some("user"), None, Some(text), None, None);
    }

    pub fn assistant(&mut self, key: &str, at: i64, text: &str) {
        let text = text.trim();
        if !text.is_empty() {
            self.push(
                key,
                at,
                "assistant",
                Some("assistant"),
                None,
                Some(text),
                None,
                None,
            );
        }
    }

    pub fn tool_use(&mut self, key: &str, at: i64, name: &str, summary: Option<&str>) {
        self.push(
            key,
            at,
            "tool_use",
            Some("assistant"),
            Some(name),
            summary,
            None,
            None,
        );
    }

    /// A tool's output. Recorded when it has text or failed; a silent success adds nothing.
    pub fn tool_result(&mut self, key: &str, at: i64, text: Option<&str>, is_error: bool) {
        if text.is_none() && !is_error {
            return;
        }
        let outcome = if is_error { "error" } else { "ok" };
        self.push(
            key,
            at,
            "tool_result",
            Some("tool"),
            None,
            None,
            text,
            Some(outcome),
        );
    }

    pub fn event_count(&self) -> usize {
        self.events.len()
    }

    pub fn finish(self) -> NormalizedTrajectory {
        let title = self
            .explicit_title
            .or(self.prompt_title.filter(|title| !title.is_empty()))
            .unwrap_or(self.default_title);
        let started_at = if self.started_at > 0 {
            self.started_at
        } else {
            self.default_time
        };
        NormalizedTrajectory {
            harness_id: self.harness_id.to_string(),
            native_session_id: self.session_id,
            project_hint: self.workspace.first().cloned(),
            workspace_paths: self.workspace,
            started_at,
            ended_at: self
                .ended_at
                .or((self.default_time > 0).then_some(self.default_time)),
            outcome: "unknown".into(),
            coverage: SourceCoverage::Complete,
            title,
            events: self.events,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn push(
        &mut self,
        key: &str,
        at: i64,
        kind: &str,
        role: Option<&str>,
        tool_name: Option<&str>,
        visible_content: Option<&str>,
        result_summary: Option<&str>,
        outcome: Option<&str>,
    ) {
        let at = if at > 0 { at } else { self.default_time };
        if at > 0 {
            if self.started_at == 0 {
                self.started_at = at;
            }
            self.ended_at = Some(at);
        }
        self.events.push(NormalizedEvent {
            logical_key: format!("{}:{key}", self.session_id),
            sequence: self.events.len() as u32 + 1,
            occurred_at: at,
            event_kind: kind.to_string(),
            role: role.map(str::to_string),
            tool_name: tool_name.map(str::to_string),
            visible_content: visible_content.map(str::to_string),
            result_summary: result_summary.map(str::to_string),
            outcome: outcome.map(str::to_string),
            metadata_json: None,
            truncated: false,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn builder() -> SessionBuilder {
        SessionBuilder::new("claude_code", "Claude Code", "s1")
    }

    #[test]
    fn numbers_events_in_order_and_keys_them_by_session() {
        let mut b = builder();
        b.user("a", 1_000, "hi");
        b.assistant("b", 2_000, "hello");
        let t = b.finish();
        assert_eq!(
            t.events.iter().map(|e| e.sequence).collect::<Vec<_>>(),
            vec![1, 2]
        );
        assert_eq!(t.events[0].logical_key, "s1:a");
        assert_eq!((t.started_at, t.ended_at), (1_000, Some(2_000)));
    }

    #[test]
    fn the_agents_own_title_beats_the_first_prompt_and_both_beat_the_default() {
        assert_eq!(builder().finish().title, "Claude Code session s1");

        let mut prompt_only = builder();
        prompt_only.user("a", 1, "Fix the login bug\nsecond line");
        assert_eq!(prompt_only.finish().title, "Fix the login bug");

        let mut with_agent_title = builder();
        with_agent_title.user("a", 1, "Fix the login bug");
        with_agent_title.title("Login bug");
        assert_eq!(with_agent_title.finish().title, "Login bug");
    }

    #[test]
    fn injected_context_and_blank_text_are_not_conversation() {
        let mut b = builder();
        b.user(
            "a",
            1,
            "<system-reminder>\ndate changed\n</system-reminder>",
        );
        b.user("b", 1, "   ");
        b.assistant("c", 1, "");
        assert_eq!(b.event_count(), 0);
        assert_eq!(b.finish().title, "Claude Code session s1");
    }

    #[test]
    fn events_without_a_time_take_the_default_time() {
        let mut b = builder().default_time(5_000);
        b.user("a", 0, "hi");
        let t = b.finish();
        assert_eq!(t.events[0].occurred_at, 5_000);
        assert_eq!((t.started_at, t.ended_at), (5_000, Some(5_000)));
    }

    #[test]
    fn the_first_workspace_is_the_project_hint_and_repeats_are_ignored() {
        let mut b = builder();
        b.workspace("/a/vox");
        b.workspace(" /a/vox ");
        b.workspace("/a/vox/apps");
        b.workspace("");
        let t = b.finish();
        assert_eq!(t.project_hint.as_deref(), Some("/a/vox"));
        assert_eq!(t.workspace_paths, vec!["/a/vox", "/a/vox/apps"]);
    }

    #[test]
    fn tool_events_carry_the_tool_and_how_it_ended() {
        let mut b = builder();
        b.tool_use("a", 1, "Read", Some("/a.md"));
        b.tool_result("b", 2, Some("boom"), true);
        b.tool_result("c", 3, None, false);
        let t = b.finish();
        assert_eq!(
            t.events.len(),
            2,
            "a result with no text and no error is dropped"
        );
        assert_eq!(t.events[0].tool_name.as_deref(), Some("Read"));
        assert_eq!(t.events[0].visible_content.as_deref(), Some("/a.md"));
        assert_eq!(t.events[1].outcome.as_deref(), Some("error"));
        assert_eq!(t.events[1].result_summary.as_deref(), Some("boom"));
    }
}

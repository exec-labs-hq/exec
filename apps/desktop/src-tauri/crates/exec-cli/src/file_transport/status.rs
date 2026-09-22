use chrono::{SecondsFormat, Utc};
use serde::Serialize;

use crate::commands::DelegateCommand;
use crate::identity::DelegatedIdentity;

const STATUS_SCHEMA: &str = "exec.worker.status/1";
const MAX_ID_BYTES: usize = 200;
const MAX_HEADLINE_SCALARS: usize = 240;

#[derive(Serialize)]
pub(super) struct StatusFile {
    schema: &'static str,
    #[serde(rename = "workerId")]
    worker_id: String,
    generation: u64,
    #[serde(rename = "updatedAt")]
    updated_at: String,
    state: &'static str,
    headline: String,
}

impl StatusFile {
    pub(super) fn from_command(
        identity: &DelegatedIdentity,
        command: &DelegateCommand,
    ) -> Result<Self, String> {
        let worker_id = identity
            .worker_id
            .as_deref()
            .filter(|value| valid_identifier(value, MAX_ID_BYTES))
            .ok_or_else(|| "this worker has an invalid file-control identity".to_owned())?
            .to_owned();
        let generation = identity
            .generation
            .filter(|generation| *generation > 0)
            .ok_or_else(|| "this worker has an invalid file-control identity".to_owned())?;
        let (state, headline) = status_for(command);
        Ok(Self {
            schema: STATUS_SCHEMA,
            worker_id,
            generation,
            updated_at: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
            state,
            headline,
        })
    }

    pub(super) fn to_json(&self) -> Result<Vec<u8>, String> {
        serde_json::to_vec(self).map_err(|error| error.to_string())
    }
}

fn status_for(command: &DelegateCommand) -> (&'static str, String) {
    match command {
        DelegateCommand::Whoami => ("working", "Checking delegated identity".to_owned()),
        DelegateCommand::Ask { question, .. } => (
            "needs_parent",
            headline(question, "Waiting for parent input"),
        ),
        DelegateCommand::Report { summary, kind, .. } => (
            if kind.as_deref() == Some("progress") {
                "working"
            } else {
                "ready"
            },
            headline(summary, "Work reported"),
        ),
        DelegateCommand::StopSelf => ("stopped", "Stopping this worker".to_owned()),
        DelegateCommand::Start { role_id, task, .. } => (
            "working",
            headline(&format!("Starting {role_id}: {task}"), "Starting a worker"),
        ),
        DelegateCommand::Message { text, .. } => (
            "working",
            headline(
                &format!("Sending message: {text}"),
                "Sending a worker message",
            ),
        ),
        DelegateCommand::Stop { worker_id } => (
            "working",
            headline(&format!("Stopping {worker_id}"), "Stopping a worker"),
        ),
        DelegateCommand::Catalog { .. }
        | DelegateCommand::List { .. }
        | DelegateCommand::Status { .. } => ("working", "Checking orchestration status".to_owned()),
    }
}

fn headline(value: &str, fallback: &str) -> String {
    let condensed = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let value = if condensed.is_empty() {
        fallback
    } else {
        &condensed
    };
    truncate_scalars(value, MAX_HEADLINE_SCALARS)
}

fn truncate_scalars(value: &str, limit: usize) -> String {
    if value.chars().count() <= limit {
        return value.to_owned();
    }
    const MARKER: &str = "...";
    value
        .chars()
        .take(limit.saturating_sub(MARKER.chars().count()))
        .collect::<String>()
        + MARKER
}

fn valid_identifier(value: &str, limit: usize) -> bool {
    !value.is_empty()
        && value.len() <= limit
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

#[cfg(test)]
mod tests {
    use super::{headline, status_for, MAX_HEADLINE_SCALARS};
    use crate::commands::DelegateCommand;

    #[test]
    fn commands_map_to_the_durable_status_contract() {
        assert_eq!(
            status_for(&DelegateCommand::Ask {
                worker_id: Some("worker-1".into()),
                generation: Some(1),
                question: "Need a product decision".into(),
                request_id: None,
            }),
            ("needs_parent", "Need a product decision".into()),
        );
        assert_eq!(
            status_for(&DelegateCommand::Report {
                worker_id: Some("worker-1".into()),
                generation: Some(1),
                summary: "Finished the migration".into(),
                artifact: None,
                request_id: None,
                kind: None,
            }),
            ("ready", "Finished the migration".into()),
        );
        assert_eq!(
            status_for(&DelegateCommand::Report {
                worker_id: Some("worker-1".into()),
                generation: Some(1),
                summary: "Migration is half complete".into(),
                artifact: None,
                request_id: None,
                kind: Some("progress".into()),
            }),
            ("working", "Migration is half complete".into()),
        );
    }

    #[test]
    fn headlines_are_one_line_and_bounded() {
        let headline = headline(&format!("first\n{}", "x".repeat(300)), "fallback");
        assert!(!headline.contains('\n'));
        assert_eq!(headline.chars().count(), MAX_HEADLINE_SCALARS);
        assert!(headline.ends_with("..."));
    }
}

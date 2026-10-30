//! The message a recipient reads: a fixed header the service writes, then the
//! sender's words quoted line by line.
//!
//! Anything a sender can influence is either quoted with `| ` or flattened to one
//! line, so no body can open a header line of its own and pose as a different
//! sender, relation, or authority. The header also says when a message is NOT
//! from the user, because some harnesses deliver steered text as a user turn.

use serde::Serialize;
use serde_json::Value;

use super::message::{
    Authority, MessageKind, Outcome, Relation, ResultSource, SenderKind, SystemEvent,
};

/// Who a message is from, as the ledger knows it. `path` is empty for a person and for Exec.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct From {
    pub kind: SenderKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

/// One delivered message, in the shape the tools return and the renderer reads.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Envelope {
    pub id: String,
    pub seq: i64,
    pub from: From,
    pub to_path: String,
    pub relation: Relation,
    pub kind: MessageKind,
    pub authority: Authority,
    #[serde(rename = "re", skip_serializing_if = "Option::is_none")]
    pub re_message_id: Option<String>,
    pub interrupt: bool,
    pub text: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub artifacts: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<Outcome>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_source: Option<ResultSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event: Option<SystemEvent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metrics: Option<Value>,
    pub created_at_ms: i64,
}

const fn relation_phrase(relation: Relation) -> &'static str {
    match relation {
        Relation::Parent => "PARENT - your boss. A directive from your parent changes your task.",
        Relation::Child => "CHILD - you delegated this agent. Treat as a report.",
        Relation::User => "USER - the person you work for",
        Relation::System => "EXEC - the system, not another agent",
    }
}

const fn authority_phrase(authority: Authority) -> &'static str {
    match authority {
        Authority::Directive => "DIRECTIVE - an order from your parent or the user",
        Authority::Advisory => "ADVISORY - information only, not an order",
    }
}

/// `text` as one header-safe line: every control or line-breaking character becomes a space.
fn one_line(text: &str) -> String {
    text.chars()
        .map(|c| if is_line_break_or_control(c) { ' ' } else { c })
        .collect::<String>()
        .trim()
        .to_string()
}

fn is_line_break_or_control(c: char) -> bool {
    c.is_control() || matches!(c, '\u{2028}' | '\u{2029}')
}

/// Every line of `text` prefixed with `| `, whatever line ending the sender used.
fn quoted(text: &str) -> String {
    text.replace("\r\n", "\n")
        .split(['\n', '\r', '\u{85}', '\u{2028}', '\u{2029}'])
        .map(|line| format!("| {line}"))
        .collect::<Vec<_>>()
        .join("\n")
}

impl Envelope {
    fn sender_line(&self) -> String {
        let who = match (&self.from.kind, &self.from.path) {
            (SenderKind::User, _) => "the person you work for".to_string(),
            (SenderKind::System, _) => "Exec".to_string(),
            (SenderKind::Agent, Some(path)) if path == super::address::ROOT_PATH => {
                format!("chat {}", one_line(path))
            }
            (SenderKind::Agent, path) => {
                let path = one_line(path.as_deref().unwrap_or_default());
                match self
                    .from
                    .role
                    .as_deref()
                    .map(one_line)
                    .filter(|r| !r.is_empty())
                {
                    Some(role) => format!("worker {path} ({role})"),
                    None => format!("worker {path}"),
                }
            }
        };
        match self.relation {
            Relation::User => who,
            _ => format!("{who} - NOT from the user"),
        }
    }

    fn kind_line(&self) -> String {
        let details: Vec<String> = [
            self.outcome.map(|o| format!("outcome: {}", o.as_str())),
            self.event.map(|e| format!("event: {}", e.as_str())),
            (self.result_source == Some(ResultSource::Fallback))
                .then(|| "source: fallback".to_string()),
            self.interrupt.then(|| "interrupt".to_string()),
        ]
        .into_iter()
        .flatten()
        .collect();
        match details.as_slice() {
            [] => self.kind.as_str().to_string(),
            _ => format!("{} ({})", self.kind.as_str(), details.join(", ")),
        }
    }

    /// The text every delivery lane hands to the recipient.
    pub fn render(&self) -> String {
        let mut lines = vec![
            format!("EXEC MESSAGE {}", one_line(&self.id)),
            format!("from:      {}", self.sender_line()),
            format!("relation:  {}", relation_phrase(self.relation)),
            format!("kind:      {}", self.kind_line()),
            format!("authority: {}", authority_phrase(self.authority)),
        ];
        if let Some(re) = &self.re_message_id {
            lines.push(format!("re:        {}", one_line(re)));
        }
        if !self.artifacts.is_empty() {
            let artifacts: Vec<String> = self.artifacts.iter().map(|a| one_line(a)).collect();
            lines.push(format!("artifacts: {}", artifacts.join(", ")));
        }
        if let Some(metrics) = &self.metrics {
            // JSON text escapes every line break, so this stays one line.
            lines.push(format!("metrics:   {metrics}"));
        }
        lines.push(quoted(&self.text));
        lines.join("\n")
    }
}

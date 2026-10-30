//! What a sender may put in a message, checked before anything is stored.

use serde_json::Value;

use super::delegation_policy::MESSAGE_MAX_CHARS;
use super::message::{MessageKind, Outcome};
use super::refusal::ServiceRefusal;
use super::report::REPORT_MAX_CHARS;

pub const ARTIFACTS_MAX: usize = 8;
pub const ARTIFACT_MAX_CHARS: usize = 256;
pub const METRICS_MAX_KEYS: usize = 32;
pub const METRICS_MAX_BYTES: usize = 4096;
pub const KEY_MAX_CHARS: usize = 128;

/// The fields a sender supplies. The service adds who it is from and how it ranks.
#[derive(Debug, Clone)]
pub struct Outgoing {
    pub to: String,
    pub kind: MessageKind,
    pub text: String,
    pub re: Option<String>,
    pub interrupt: bool,
    pub artifacts: Vec<String>,
    pub outcome: Option<Outcome>,
    pub metrics: Option<Value>,
    /// Makes a repeat of this send return the first one's receipt.
    pub key: String,
}

/// The stored text of the optional fields.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Encoded {
    pub artifacts_json: String,
    pub metrics_json: Option<String>,
}

fn no_control(text: &str) -> bool {
    text.chars().all(|c| !c.is_control())
}

/// Check `outgoing` and encode its optional fields, or name the field that is wrong.
pub fn validate(outgoing: &Outgoing) -> Result<Encoded, ServiceRefusal> {
    let bad = ServiceRefusal::invalid_argument;
    let text_chars = outgoing.text.chars().count();
    // A result may run to a report, which the store keeps whole. Every other message is one line
    // of talk, and stays within what a message carries.
    let text_max = if outgoing.kind == MessageKind::Result {
        REPORT_MAX_CHARS
    } else {
        MESSAGE_MAX_CHARS
    };
    if text_chars == 0 || text_chars > text_max {
        return Err(bad("text"));
    }
    let key_ok = (1..=KEY_MAX_CHARS).contains(&outgoing.key.len())
        && outgoing
            .key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'-'));
    if !key_ok {
        return Err(bad("key"));
    }
    let is_result = outgoing.kind == MessageKind::Result;
    if outgoing.outcome.is_some() != is_result {
        return Err(bad("outcome"));
    }
    if outgoing.metrics.is_some() && !is_result {
        return Err(bad("metrics"));
    }
    if outgoing.re.is_some() != (outgoing.kind == MessageKind::Answer) {
        return Err(bad("re"));
    }
    if outgoing.artifacts.len() > ARTIFACTS_MAX
        || outgoing
            .artifacts
            .iter()
            .any(|a| a.is_empty() || a.chars().count() > ARTIFACT_MAX_CHARS || !no_control(a))
    {
        return Err(bad("artifacts"));
    }
    Ok(Encoded {
        artifacts_json: Value::from(outgoing.artifacts.clone()).to_string(),
        metrics_json: outgoing.metrics.as_ref().map(metrics_text).transpose()?,
    })
}

/// A flat object of numbers, strings, and booleans, small enough to store and show.
fn metrics_text(metrics: &Value) -> Result<String, ServiceRefusal> {
    let bad = || ServiceRefusal::invalid_argument("metrics");
    let object = metrics.as_object().ok_or_else(bad)?;
    let flat = object
        .values()
        .all(|v| v.is_number() || v.is_boolean() || v.is_string());
    let text = metrics.to_string();
    if object.len() > METRICS_MAX_KEYS || !flat || text.len() > METRICS_MAX_BYTES {
        return Err(bad());
    }
    Ok(text)
}

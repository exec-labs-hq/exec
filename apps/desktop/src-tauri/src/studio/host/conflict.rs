//! PRIVATE bounded host lease-conflict context (contracts 12.1 "bounded lease-conflict recovery").
//! Never serialized to the Console, never added to `ServiceError`. Malformed, oversized, unknown-field
//! or non-busy details are DISCARDED, never truncated.
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

/// A failed host call: the unchanged canonical error plus optional private recovery context.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CallFailure {
    pub(crate) error: ServiceError,
    /// Boxed so the failure stays small in `Result` (Clippy result_large_err).
    pub(crate) conflict: Option<Box<LeaseConflict>>,
}

impl From<ServiceError> for CallFailure {
    /// Every non-host failure (timeout, unavailable, epoch fence, ...) carries no conflict.
    fn from(error: ServiceError) -> Self {
        Self {
            error,
            conflict: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LeaseConflict {
    pub(crate) holder: String,
    pub(crate) scope: LeaseScope,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum LeaseScope {
    Page(String),
    Node(String),
}

const MAX_TAIL: usize = 128;

/// Existing host actor grammar: `(person|agent|system):[A-Za-z0-9_:.-]{1,128}` (host/src/schema.ts).
fn holder(value: &str) -> bool {
    let Some((kind, tail)) = value.split_once(':') else {
        return false;
    };
    matches!(kind, "person" | "agent" | "system")
        && (1..=MAX_TAIL).contains(&tail.len())
        && tail
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b':' | b'.' | b'-'))
}

/// Existing native/host id bound: 1..=128 UTF-8 bytes.
fn scope_id(value: &Value) -> Option<String> {
    let text = value.as_str()?;
    (1..=MAX_TAIL)
        .contains(&text.len())
        .then(|| text.to_owned())
}

impl LeaseConflict {
    /// `error` is the host response's `error` object. `Some` only for code `busy` whose `details` is an
    /// object with EXACTLY the keys `holder` and `scope`, where `scope` has EXACTLY one key, `page` or `node`.
    pub(crate) fn from_response(error: &Value) -> Option<Self> {
        if error.get("code").and_then(Value::as_str) != Some("busy") {
            return None;
        }
        let details = error.get("details")?.as_object()?;
        if details.len() != 2 {
            return None;
        }
        let holder_text = details.get("holder")?.as_str()?;
        let scope = details.get("scope")?.as_object()?;
        if !holder(holder_text) || scope.len() != 1 {
            return None;
        }
        let scope = match (scope.get("page"), scope.get("node")) {
            (Some(page), None) => LeaseScope::Page(scope_id(page)?),
            (None, Some(node)) => LeaseScope::Node(scope_id(node)?),
            _ => return None,
        };
        Some(Self {
            holder: holder_text.to_owned(),
            scope,
        })
    }

    /// The MCP `busy` details object: `{holder, scope:{page}|{node}}` (contracts 3).
    pub(crate) fn to_details(&self) -> Value {
        let scope = match &self.scope {
            LeaseScope::Page(id) => json!({"page": id}),
            LeaseScope::Node(id) => json!({"node": id}),
        };
        json!({"holder": self.holder, "scope": scope})
    }
}

#[cfg(test)]
#[path = "conflict_tests.rs"]
mod tests;

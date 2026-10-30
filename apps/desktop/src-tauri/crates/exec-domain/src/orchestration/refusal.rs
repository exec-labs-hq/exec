//! A refusal the swarm tools report as `details.code`.

use serde_json::{json, Value};

/// Codes a caller may retry later with the same call.
const RETRYABLE: [&str; 8] = [
    "rate_limited",
    "inbox_full",
    "inbox_backlog",
    "queue_full",
    "lease_held",
    "worktree_cohort_full",
    "children_outstanding",
    "transient",
];

#[derive(Debug, Clone, PartialEq)]
pub struct ServiceRefusal {
    pub code: &'static str,
    pub retryable: bool,
    /// Extra facts a caller can act on, such as `{"field": "text"}`.
    pub details: Value,
}

impl ServiceRefusal {
    pub fn new(code: &'static str) -> Self {
        Self {
            code,
            retryable: RETRYABLE.contains(&code),
            details: json!({}),
        }
    }

    pub fn with(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.details[key] = value.into();
        self
    }

    /// The argument that is wrong.
    pub fn invalid_argument(field: &str) -> Self {
        Self::new("invalid_arguments").with("field", field)
    }
}

impl From<String> for ServiceRefusal {
    /// A database failure. The text stays out of the refusal on purpose.
    fn from(_: String) -> Self {
        Self::new("internal")
    }
}

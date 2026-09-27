//! Bounded browser-tab capacity and agent-safe limit failures.

use serde_json::{json, Value};

/// Tabs one chat may keep open or reserve at once.
pub(super) const MAX_TABS_PER_SESSION: usize = 8;
/// Agent tabs open or reserved at once across every chat.
pub(super) const MAX_AGENT_TABS: usize = 24;

/// A quota snapshot taken while the ownership ledger is locked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct BrowserTabCapacity {
    session_active: usize,
    global_active: usize,
}

impl BrowserTabCapacity {
    pub(super) fn new(session_active: usize, global_active: usize) -> Self {
        Self {
            session_active,
            global_active,
        }
    }

    pub(super) fn as_json(self) -> Value {
        json!({
            "session": { "active": self.session_active, "limit": MAX_TABS_PER_SESSION },
            "global": { "active": self.global_active, "limit": MAX_AGENT_TABS },
        })
    }
}

/// A quota refusal with only the calling chat's opaque tab numbers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum CapacityExceeded {
    Session {
        capacity: BrowserTabCapacity,
        tabs: Vec<u32>,
    },
    Global {
        capacity: BrowserTabCapacity,
        tabs: Vec<u32>,
    },
}

impl CapacityExceeded {
    pub(super) fn message(&self) -> String {
        let (capacity, tabs, scope) = match self {
            Self::Session { capacity, tabs } => (*capacity, tabs, "this chat"),
            Self::Global { capacity, tabs } => (*capacity, tabs, "all chats"),
        };
        let total = match self {
            Self::Session { .. } => capacity.session_active,
            Self::Global { .. } => capacity.global_active,
        };
        let limit = match self {
            Self::Session { .. } => MAX_TABS_PER_SESSION,
            Self::Global { .. } => MAX_AGENT_TABS,
        };
        let handles = tab_handles(tabs);
        let close = tabs
            .first()
            .map(|tab| format!(" Close one you own with browser_close({{ \"tab\": {tab} }})."))
            .unwrap_or_else(|| " Wait for capacity, then try browser_open again.".to_owned());

        format!(
            "Browser tab limit reached: {total} of {limit} active tabs are open in {scope}. \
             This chat's active tab handles: {handles}.{close}"
        )
    }

    /// The bounded recovery context agents need without exposing another chat.
    pub(super) fn details(&self) -> Value {
        let (capacity, tabs, scope) = match self {
            Self::Session { capacity, tabs } => (*capacity, tabs, "session"),
            Self::Global { capacity, tabs } => (*capacity, tabs, "global"),
        };
        json!({
            "resource": "browser_tab",
            "scope": scope,
            "session": { "active": capacity.session_active, "limit": MAX_TABS_PER_SESSION },
            "global": { "active": capacity.global_active, "limit": MAX_AGENT_TABS },
            "tabs": tabs,
            "close": { "tool": "browser_close", "argument": "tab" },
        })
    }
}

fn tab_handles(tabs: &[u32]) -> String {
    if tabs.is_empty() {
        "none".to_owned()
    } else {
        tabs.iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(", ")
    }
}

#[cfg(test)]
mod tests {
    use super::{BrowserTabCapacity, CapacityExceeded};

    #[test]
    fn a_session_limit_error_names_only_its_own_handles() {
        let error = CapacityExceeded::Session {
            capacity: BrowserTabCapacity::new(8, 24),
            tabs: vec![1, 3, 8],
        };

        assert_eq!(
            error.message(),
            "Browser tab limit reached: 8 of 8 active tabs are open in this chat. This chat's active tab handles: 1, 3, 8. Close one you own with browser_close({ \"tab\": 1 })."
        );
    }

    #[test]
    fn a_global_limit_error_does_not_expose_other_chats() {
        let error = CapacityExceeded::Global {
            capacity: BrowserTabCapacity::new(1, 24),
            tabs: vec![4],
        };

        let message = error.message();
        assert!(message.starts_with("Browser tab limit reached: 24 of 24"));
        assert!(message.contains("This chat's active tab handles: 4"));
        assert!(!message.contains("other chat"));
    }

    #[test]
    fn recovery_details_contain_only_safe_capacity_metadata() {
        let error = CapacityExceeded::Session {
            capacity: BrowserTabCapacity::new(8, 24),
            tabs: vec![1, 3, 8],
        };

        assert_eq!(
            error.details(),
            serde_json::json!({
                "resource": "browser_tab",
                "scope": "session",
                "session": { "active": 8, "limit": 8 },
                "global": { "active": 24, "limit": 24 },
                "tabs": [1, 3, 8],
                "close": { "tool": "browser_close", "argument": "tab" },
            })
        );
    }
}

//! The unread-message trailer an orchestration session sees on its tool results.
//!
//! A session that takes part in a swarm learns of new messages without polling:
//! when the number waiting for it changes, the next result carries one extra line,
//! `inbox: N unread`. An unchanged count adds nothing, so a quiet inbox costs no tokens.

use std::sync::Mutex;

use serde_json::{json, Value};

use crate::authority::{CapabilityAuthority, OrchestrationAccess};
use crate::limits::lock;
use crate::provider::Principal;

/// What one session last heard about its inbox.
#[derive(Default)]
pub(crate) struct Trailer {
    last_reported: Mutex<u64>,
}

impl Trailer {
    /// Add the trailer to a successful call `result` when the unread count moved.
    ///
    /// Only a conversation that may use the swarm tools is told: a session with
    /// no access, a finished worker's read-back, a canvas, and the local user
    /// have no inbox here.
    pub(crate) fn decorate(
        &self,
        authority: Option<&dyn CapabilityAuthority>,
        principal: &Principal,
        result: &mut Value,
    ) {
        let (Some(authority), Principal::Conversation(scope)) = (authority, principal) else {
            return;
        };
        if !matches!(
            scope.orchestration,
            OrchestrationAccess::Member | OrchestrationAccess::Delegate
        ) || result["isError"] != json!(false)
        {
            return;
        }
        let Some(unread) = authority.unread_messages(scope) else {
            return;
        };
        let mut last = lock(&self.last_reported);
        if *last == unread {
            return;
        }
        *last = unread;
        if let Some(content) = result["content"].as_array_mut() {
            content.push(json!({ "type": "text", "text": format!("inbox: {unread} unread") }));
        }
    }
}

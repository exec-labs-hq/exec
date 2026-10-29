use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_mcp_hub::{OrchestrationAccess, Principal, Provider, ToolCall};
use serde_json::json;

use super::support::{fixture, scope};

#[test]
fn one_cancel_before_wait_registration_is_not_lost() {
    let f = fixture();
    let cancelled = Arc::new(AtomicBool::new(false));
    // Match the hub: set the admitted call's token before forwarding one cancel.
    cancelled.store(true, Ordering::Release);
    f.provider.cancel("early-wait");
    let outcome = f
        .provider
        .call_with_cancellation(
            ToolCall {
                call_id: "early-wait".into(),
                session: "early-session".into(),
                tool: "orchestration_wait".into(),
                principal: Principal::Conversation(scope(
                    "conv-root",
                    OrchestrationAccess::Delegate,
                )),
                arguments: json!({ "timeoutMs": 1000 }),
                deadline: Instant::now() + Duration::from_secs(5),
            },
            cancelled,
        )
        .unwrap();
    assert_eq!(outcome.value["reason"], "closing");
    assert_eq!(outcome.value["ready"], false);
    assert!(f.provider.waits().is_empty(), "registration is released");
}

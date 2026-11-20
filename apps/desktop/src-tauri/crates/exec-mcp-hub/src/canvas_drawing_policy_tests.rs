use super::*;
use crate::{CanvasScope, ConversationScope};
use serde_json::json;

struct Authority(bool);
impl CapabilityAuthority for Authority {
    fn verify(&self, _: &str) -> Option<ConversationScope> {
        None
    }
    fn still_valid(&self, _: &ConversationScope) -> bool {
        true
    }
    fn permits_loop_run(&self, _: &ConversationScope) -> bool {
        false
    }
    fn permits_canvas_extension(&self, _: &ConversationScope, writes: bool) -> bool {
        self.0 || !writes
    }
}

#[test]
fn a_new_canvas_variant_cannot_borrow_legacy_authority() {
    let managed = Principal::Conversation(ConversationScope {
        user_id: "u".into(),
        thread_id: "t".into(),
        conversation_id: "c".into(),
        run_id: None,
        orchestration: OrchestrationAccess::None,
        capability_id: "cap".into(),
    });
    let canvas = Principal::Canvas(CanvasScope {
        user_id: "u".into(),
        account_epoch: 1,
        thread_id: "t".into(),
        project_id: "p".into(),
        run_id: "r".into(),
        harness_session_id: "s".into(),
        capability_id: "cap".into(),
    });
    let writer = Authority(true);
    let reader = Authority(false);
    let edit = json!({"name":"edit_drawing"});
    let read = json!({"name":"read_drawing"});
    assert!(permits_canvas_extension(
        &managed,
        "canvas_call",
        &read,
        Some(&reader)
    ));
    assert!(!permits_canvas_extension(
        &managed,
        "canvas_apply",
        &edit,
        Some(&reader)
    ));
    assert!(permits_canvas_extension(
        &managed,
        "canvas_apply",
        &edit,
        Some(&writer)
    ));
    assert!(permits_canvas_extension(
        &canvas,
        "canvas_apply",
        &edit,
        Some(&writer)
    ));
    assert!(!permits_canvas_extension(
        &canvas,
        "canvas_apply",
        &json!({"name":"drawing_history"}),
        Some(&writer)
    ));
    assert!(!permits_canvas_extension(
        &canvas,
        "canvas_list",
        &json!({"include_drafts":true}),
        Some(&writer)
    ));
    assert!(!permits_canvas_extension(
        &Principal::LocalUser,
        "canvas_call",
        &read,
        Some(&writer)
    ));
    assert!(permits_canvas_extension(
        &Principal::LocalUser,
        "canvas_call",
        &json!({"name":"describe"}),
        Some(&writer)
    ));
}

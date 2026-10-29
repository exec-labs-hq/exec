//! Hub::authorizes: the retained-call recheck delegates the hub's current
//! authority (contracts 12.2). Pure synchronous checks; synthetic scopes only.
use crate::{
    CanvasScope, CapabilityAuthority, ConversationScope, Hub, OrchestrationAccess, Principal,
};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

fn conversation() -> Principal {
    Principal::Conversation(ConversationScope {
        user_id: "user".into(),
        thread_id: "thread".into(),
        conversation_id: "conversation".into(),
        run_id: None,
        orchestration: OrchestrationAccess::None,
        capability_id: "conversation-capability".into(),
    })
}
fn canvas() -> Principal {
    Principal::Canvas(CanvasScope {
        user_id: "user".into(),
        account_epoch: 7,
        thread_id: "thread".into(),
        project_id: "cp_00000000-0000-4000-8000-000000000001".into(),
        run_id: "run".into(),
        harness_session_id: "00000000-0000-4000-8000-000000000002".into(),
        capability_id: "canvas-capability".into(),
    })
}

struct Authority {
    conversation_live: AtomicBool,
    canvas_live: AtomicBool,
    conversation_checks: AtomicUsize,
    canvas_checks: AtomicUsize,
}
impl Authority {
    fn new(conversation: bool, canvas: bool) -> Arc<Self> {
        Arc::new(Self {
            conversation_live: AtomicBool::new(conversation),
            canvas_live: AtomicBool::new(canvas),
            conversation_checks: AtomicUsize::new(0),
            canvas_checks: AtomicUsize::new(0),
        })
    }
}
impl CapabilityAuthority for Authority {
    fn permits_loop_run(&self, _scope: &ConversationScope) -> bool {
        false
    }

    fn verify(&self, _: &str) -> Option<ConversationScope> {
        None
    }
    fn still_valid(&self, _: &ConversationScope) -> bool {
        self.conversation_checks.fetch_add(1, Ordering::SeqCst);
        self.conversation_live.load(Ordering::SeqCst)
    }
    fn still_valid_canvas(&self, _: &CanvasScope) -> bool {
        self.canvas_checks.fetch_add(1, Ordering::SeqCst);
        self.canvas_live.load(Ordering::SeqCst)
    }
}

/// Implements only the pre-Canvas required methods; Canvas defaults must fail closed.
struct ConversationOnly;
impl CapabilityAuthority for ConversationOnly {
    fn permits_loop_run(&self, _scope: &ConversationScope) -> bool {
        false
    }

    fn verify(&self, _: &str) -> Option<ConversationScope> {
        None
    }
    fn still_valid(&self, _: &ConversationScope) -> bool {
        true
    }
}

#[test]
fn installed_authority_denies_unpaired_local_user() {
    let hub = Hub::new();
    assert!(hub.authorizes(&Principal::LocalUser));
    let authority = Authority::new(false, false);
    hub.set_authority(authority.clone());
    assert!(!hub.authorizes(&Principal::LocalUser));
    assert_eq!(authority.conversation_checks.load(Ordering::SeqCst), 0);
    assert_eq!(authority.canvas_checks.load(Ordering::SeqCst), 0);
}

#[test]
fn scoped_principals_fail_closed_when_no_authority_is_installed() {
    let hub = Hub::new();
    assert!(!hub.authorizes(&conversation()));
    assert!(!hub.authorizes(&canvas()));
}

#[test]
fn conversation_follows_still_valid_and_never_consults_canvas() {
    let hub = Hub::new();
    let authority = Authority::new(true, false);
    hub.set_authority(authority.clone());
    assert!(hub.authorizes(&conversation()));
    authority.conversation_live.store(false, Ordering::SeqCst);
    assert!(
        !hub.authorizes(&conversation()),
        "revoked conversation stayed authorized"
    );
    assert_eq!(authority.conversation_checks.load(Ordering::SeqCst), 2);
    assert_eq!(authority.canvas_checks.load(Ordering::SeqCst), 0);
}

#[test]
fn canvas_follows_still_valid_canvas_and_never_consults_conversation() {
    let hub = Hub::new();
    let authority = Authority::new(true, true);
    hub.set_authority(authority.clone());
    assert!(hub.authorizes(&canvas()));
    authority.canvas_live.store(false, Ordering::SeqCst);
    assert!(
        !hub.authorizes(&canvas()),
        "a stale Canvas scope was authorized by a still-valid conversation"
    );
    assert_eq!(authority.canvas_checks.load(Ordering::SeqCst), 2);
    assert_eq!(authority.conversation_checks.load(Ordering::SeqCst), 0);
}

#[test]
fn a_revoked_scope_does_not_affect_the_other_principal_kind() {
    let hub = Hub::new();
    let authority = Authority::new(false, true);
    hub.set_authority(authority);
    assert!(!hub.authorizes(&conversation()));
    assert!(hub.authorizes(&canvas()));
}

#[test]
fn the_current_authority_is_used_after_replacement() {
    let hub = Hub::new();
    hub.set_authority(Authority::new(false, false));
    assert!(!hub.authorizes(&canvas()));
    hub.set_authority(Authority::new(true, true));
    assert!(hub.authorizes(&canvas()));
    assert!(hub.authorizes(&conversation()));
}

#[test]
fn an_authority_without_canvas_methods_fails_canvas_closed() {
    let hub = Hub::new();
    hub.set_authority(Arc::new(ConversationOnly));
    assert!(hub.authorizes(&conversation()));
    assert!(!hub.authorizes(&canvas()));
}

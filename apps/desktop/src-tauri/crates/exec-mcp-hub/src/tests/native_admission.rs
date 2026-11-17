//! Pending terminal work cannot delay an already authenticated MCP hello.
use crate::{CapabilityAuthority, ConversationScope, Hub, OrchestrationAccess};
use std::io::{self, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
struct Authority;
impl CapabilityAuthority for Authority {
    fn verify(&self, token: &str) -> Option<ConversationScope> {
        (token == "managed-proof").then(|| ConversationScope {
            user_id: "u".into(),
            thread_id: "t".into(),
            conversation_id: "c".into(),
            run_id: None,
            orchestration: OrchestrationAccess::None,
            capability_id: "cap".into(),
        })
    }
    fn still_valid(&self, _: &ConversationScope) -> bool {
        true
    }
    fn permits_loop_run(&self, _: &ConversationScope) -> bool {
        false
    }
}
#[derive(Clone, Default)]
struct Output(Arc<Mutex<Vec<u8>>>);
impl Write for Output {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
#[test]
fn authenticated_or_restricted_hellos_never_wait_for_pending_native_admission() {
    let hub = Hub::new();
    hub.set_authority(Arc::new(Authority));
    for hello in [
        r#"{"t":"hello","v":1,"token":"managed-proof"}"#,
        r#"{"t":"hello","v":1,"token":"stale-proof"}"#,
        r#"{"t":"hello","v":1,"required_principal":"canvas"}"#,
        r#"{"t":"hello","v":1,"required_principal":"external"}"#,
    ] {
        let calls = AtomicUsize::new(0);
        let native = || {
            calls.fetch_add(1, Ordering::SeqCst);
            panic!("must not wait for pending terminal work")
        };
        let output = Output::default();
        hub.serve_with_native(
            std::io::Cursor::new(format!("{hello}\n")),
            output.clone(),
            || {},
            &|| false,
            &native,
        )
        .unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        let data = output.0.lock().unwrap();
        let first = data
            .split(|byte| *byte == b'\n')
            .find(|line| !line.is_empty())
            .unwrap();
        let reply: serde_json::Value = serde_json::from_slice(first).unwrap();
        assert_eq!(
            reply["t"],
            if hello.contains("managed-proof") {
                "welcome"
            } else {
                "rejected"
            }
        );
    }
}
#[test]
fn ordinary_tokenless_hello_alone_may_discover_its_native_parent() {
    let hub = Hub::new();
    hub.set_authority(Arc::new(Authority));
    let calls = AtomicUsize::new(0);
    let native = || {
        calls.fetch_add(1, Ordering::SeqCst);
        None
    };
    hub.serve_with_native(
        std::io::Cursor::new(b"{\"t\":\"hello\",\"v\":1}\n"),
        Output::default(),
        || {},
        &|| false,
        &native,
    )
    .unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

//! The hub retains cancellation until the provider can register its wait.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use exec_mcp_protocol::tool::{ToolDescriptor, ToolOutcome};
use serde_json::json;

use super::support::{tool, Agent};
use crate::{Hub, Provider, ToolCall};

struct BeforeRegistration {
    entered: SyncSender<()>,
    release: Mutex<Receiver<()>>,
    cancelled: SyncSender<()>,
    observed: SyncSender<bool>,
}

impl Provider for BeforeRegistration {
    fn id(&self) -> &str {
        "early-cancel"
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        vec![tool("early_wait", None, None)]
    }
    fn call(&self, _: ToolCall) -> ToolOutcome {
        panic!("the hub must forward its cancellation token")
    }
    fn call_with_cancellation(&self, _: ToolCall, token: Arc<AtomicBool>) -> ToolOutcome {
        self.entered.send(()).unwrap();
        self.release
            .lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(5))
            .unwrap();
        self.observed.send(token.load(Ordering::Acquire)).unwrap();
        Ok(json!({}).into())
    }
    fn cancel(&self, _: &str) {
        self.cancelled.send(()).unwrap();
    }
}

#[test]
fn admitted_cancel_token_reaches_provider_before_registration() {
    let (entered_tx, entered) = mpsc::sync_channel(1);
    let (release, release_rx) = mpsc::sync_channel(1);
    let (cancelled_tx, cancelled) = mpsc::sync_channel(1);
    let (observed_tx, observed) = mpsc::sync_channel(1);
    let hub = Hub::new();
    hub.registry()
        .register(Arc::new(BeforeRegistration {
            entered: entered_tx,
            release: Mutex::new(release_rx),
            cancelled: cancelled_tx,
            observed: observed_tx,
        }))
        .unwrap();
    let mut agent = Agent::connect(&hub);
    agent.send(json!({"t":"hello","v":1,"client":"test"}));
    assert_eq!(agent.receive()["t"], "welcome");
    agent.call(1, "early_wait", json!({}));
    entered.recv_timeout(Duration::from_secs(5)).unwrap();
    agent
        .send(json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1}}));
    cancelled.recv_timeout(Duration::from_secs(5)).unwrap();
    release.send(()).unwrap();
    assert!(observed.recv_timeout(Duration::from_secs(5)).unwrap());
}

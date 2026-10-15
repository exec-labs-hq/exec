//! A real serve lifetime must retire authority before provider cancellation.
use std::io::{BufRead, BufReader, Write};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, Weak};
use std::thread;
use std::time::{Duration, Instant};

use super::support::tool;
use crate::{Hub, Principal, Provider, Registry, ToolCall};
use exec_mcp_protocol::tool::{ToolDescriptor, ToolOutcome};
use serde_json::{json, Value};

struct PendingProvider {
    registry: Weak<Registry>,
    started: mpsc::SyncSender<String>,
    entered: mpsc::SyncSender<()>,
    finished: mpsc::SyncSender<()>,
    release: (Mutex<bool>, Condvar),
    ends: AtomicUsize,
    cancel_panics: bool,
}
impl PendingProvider {
    fn release(&self) {
        *self.release.0.lock().unwrap() = true;
        self.release.1.notify_all();
    }
}
impl Provider for PendingProvider {
    fn id(&self) -> &str {
        "admission"
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        vec![tool("admission_hold", Some(10_000), Some(1))]
    }
    fn call(&self, _: ToolCall) -> ToolOutcome {
        self.entered.send(()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut released = self.release.0.lock().unwrap();
        while !*released {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let (next, _) = self.release.1.wait_timeout(released, remaining).unwrap();
            released = next;
        }
        let _ = self.finished.send(());
        Ok(json!({}).into())
    }
    fn cancel(&self, _: &str) {
        assert!(!self.cancel_panics, "synthetic cancellation callback panic");
    }
    fn session_started(&self, session: &str, _: Option<&str>, _: Option<&str>, _: Option<&str>) {
        self.started.send(session.to_owned()).unwrap();
    }
    fn session_ended(&self, session: &str) {
        assert!(self
            .registry
            .upgrade()
            .unwrap()
            .session_metadata(session)
            .is_none());
        self.ends.fetch_add(1, Ordering::SeqCst);
    }
}
struct ReleaseOnDrop(Arc<PendingProvider>);
impl Drop for ReleaseOnDrop {
    fn drop(&mut self) {
        self.0.release();
    }
}

#[derive(Default)]
struct LateProvider(AtomicUsize);
impl Provider for LateProvider {
    fn id(&self) -> &str {
        "late"
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        vec![]
    }
    fn call(&self, _: ToolCall) -> ToolOutcome {
        unreachable!()
    }
    fn session_started(&self, _: &str, _: Option<&str>, _: Option<&str>, _: Option<&str>) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

fn send(stream: &mut UnixStream, value: Value) {
    serde_json::to_writer(&mut *stream, &value).unwrap();
    stream.write_all(b"\n").unwrap();
}
fn receive(input: &mut BufReader<UnixStream>) -> Value {
    let mut line = String::new();
    input.read_line(&mut line).unwrap();
    serde_json::from_str(&line).unwrap()
}

fn retirement_case(cancel_panics: bool) {
    let hub = Hub::new();
    let (started_tx, started) = mpsc::sync_channel(1);
    let (entered_tx, entered) = mpsc::sync_channel(1);
    let (finished_tx, finished) = mpsc::sync_channel(1);
    let provider = Arc::new(PendingProvider {
        registry: Arc::downgrade(hub.registry()),
        started: started_tx,
        entered: entered_tx,
        finished: finished_tx,
        release: (Mutex::new(false), Condvar::new()),
        ends: AtomicUsize::new(0),
        cancel_panics,
    });
    let _release = ReleaseOnDrop(provider.clone());
    hub.registry().register(provider.clone()).unwrap();
    let (mut peer, server) = UnixStream::pair().unwrap();
    peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
    server
        .set_read_timeout(Some(Duration::from_millis(20)))
        .unwrap();
    let mut input = BufReader::new(peer.try_clone().unwrap());
    let serving_hub = hub.clone();
    let (ended_tx, ended) = mpsc::sync_channel(1);
    let serving = thread::spawn(move || {
        let reader = server.try_clone().unwrap();
        let closer = server.try_clone().unwrap();
        let result = catch_unwind(AssertUnwindSafe(|| {
            serving_hub.serve(
                reader,
                server,
                move || {
                    let _ = closer.shutdown(Shutdown::Both);
                },
                Principal::LocalUser,
                &|| false,
            )
        }));
        ended_tx.send(result.is_err()).unwrap();
    });
    send(
        &mut peer,
        json!({"t":"hello","v":1,"workspace_path":"/owned"}),
    );
    assert_eq!(receive(&mut input), json!({"t":"welcome","v":1}));
    let session = started.recv_timeout(Duration::from_secs(2)).unwrap();
    assert!(hub.registry().session_metadata(&session).is_some());
    send(
        &mut peer,
        json!({"jsonrpc":"2.0","id":1,"method":"initialize",
        "params":{"protocolVersion":"2025-03-26"}}),
    );
    assert_eq!(receive(&mut input)["id"], 1);
    send(
        &mut peer,
        json!({"jsonrpc":"2.0","id":2,"method":"tools/call",
        "params":{"name":"admission_hold","arguments":{}}}),
    );
    entered.recv_timeout(Duration::from_secs(2)).unwrap();
    peer.shutdown(Shutdown::Both).unwrap();
    assert_eq!(
        ended.recv_timeout(Duration::from_secs(2)).unwrap(),
        cancel_panics
    );
    serving.join().unwrap();
    let absent = hub.registry().session_metadata(&session).is_none();
    let late = Arc::new(LateProvider::default());
    hub.registry().register(late.clone()).unwrap();
    provider.release();
    finished.recv_timeout(Duration::from_secs(2)).unwrap();
    assert!(
        absent,
        "ended session authority survived a cancellation failure"
    );
    assert_eq!(provider.ends.load(Ordering::SeqCst), 1);
    assert_eq!(
        late.0.load(Ordering::SeqCst),
        0,
        "ended metadata was replayed"
    );
}

#[test]
fn panicking_cancel_cannot_retain_ended_session_admission() {
    retirement_case(true);
}
#[test]
fn ordinary_cancel_retires_admission_exactly_once() {
    retirement_case(false);
}

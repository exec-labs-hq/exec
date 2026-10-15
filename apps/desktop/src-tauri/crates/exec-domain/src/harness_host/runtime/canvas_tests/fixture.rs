//! Test support: a real bridge over a fake node host, with exact child ownership and no sleeps.
//!
//! Provenance (the supervisor byte-copies, nothing here retypes them): the shim layout is
//! `loop_engine/close_native_ack_tests.rs` `Fixture::new` (a tsx shim and `dist/harness-host/main.js` in
//! a tempdir core root, `HarnessHostBridge::spawn`, `*state.lock() = Running{..}`); the ready payload is
//! `bridge/tests.rs` (`session.ready`); the observer is the REAL `RuntimeEventObserver`, whose real
//! `disconnected()` locks `artifact_recovery_gate`.
//! Gates are files in the host cwd: `hold` defers create, `fail-close` refuses close, `hold-close` defers
//! close, `hold-exit` ignores the polite shutdown frame, `eof` closes the host's protocol stdout but keeps
//! it running, and `shutdown-received` is WRITTEN BY THE HOST when it receives the shutdown frame.
use std::time::{Duration, Instant};

use super::super::*;
use super::gate::report_fault;
use crate::harness_host::bridge::{HarnessHostBridge, HarnessHostLaunchConfig};
use crate::harness_host::protocol::HARNESS_PROTOCOL_VERSION;
use crate::operation::process::ChildProcessRegistry;
use crate::SubscriberId;

pub(super) use super::helpers::*;
use super::host_script::HOST;
pub(super) use crate::harness_host::bridge::{StopFacts, StopProof};

#[derive(Default)]
pub(super) struct Sink(pub(super) Mutex<Vec<(String, Value)>>);

impl EventSink for Sink {
    fn publish(&self, _: EventScope, event: &str, payload: Value) {
        self.0.lock().unwrap().push((event.to_owned(), payload));
    }
}

#[derive(Default)]
pub(super) struct Grants {
    pub(super) revoked: Mutex<Vec<String>>,
    /// Whether the slot was still admitted when each revoke ran (it must never be).
    pub(super) seen: Mutex<Vec<bool>>,
    pub(super) runtime: Mutex<Option<Weak<HarnessHostRuntime>>>,
    pub(super) request: Mutex<Option<CanvasMcpGrantRequest>>,
}

impl CanvasMcpCapabilityPort for Grants {
    fn issue(&self, request: CanvasMcpGrantRequest) -> Result<String, ServiceError> {
        *self.request.lock().unwrap() = Some(request);
        Ok("A".repeat(43))
    }

    fn revoke_session(&self, id: &str) {
        let admitted = self
            .runtime
            .lock()
            .unwrap()
            .as_ref()
            .and_then(Weak::upgrade)
            .zip(self.request.lock().unwrap().clone())
            .is_some_and(|(runtime, request)| runtime.canvas_session_is_admitted(&request));
        self.seen.lock().unwrap().push(admitted);
        self.revoked.lock().unwrap().push(id.to_owned());
    }
}

/// A bridge whose physical cleanup could not be acknowledged is moved here, NOT dropped: the strong
/// bridge (and so its child owner) and the tempdir stay alive for inspection.
struct Retained {
    _bridges: Vec<Arc<HarnessHostBridge>>,
    _dir: tempfile::TempDir,
}

static RETAINED: Mutex<Vec<Retained>> = Mutex::new(Vec::new());

/// Child ownership, created BEFORE anything irreversible. On drop it calls the idempotent `shutdown()`
/// and waits, finitely, for the captured witness to report BOTH facts; a bridge that does not
/// acknowledge keeps its REAL owner and directory in `RETAINED`.
pub(super) struct Cleanup {
    bridges: Mutex<Vec<Arc<HarnessHostBridge>>>,
    dir: Option<tempfile::TempDir>,
}

impl Cleanup {
    pub(super) fn new() -> Self {
        Self {
            bridges: Mutex::new(vec![]),
            dir: Some(tempfile::tempdir().unwrap()),
        }
    }

    pub(super) fn path(&self) -> &std::path::Path {
        self.dir.as_ref().unwrap().path()
    }

    pub(super) fn adopt(&self, bridge: Arc<HarnessHostBridge>) -> Arc<HarnessHostBridge> {
        self.bridges.lock().unwrap().push(bridge.clone());
        bridge
    }
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        let bridges: Vec<_> = self
            .bridges
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .drain(..)
            .collect();
        let (mut unresolved, mut proofs) = (Vec::new(), Vec::new());
        for bridge in bridges {
            let witness = bridge.stop_witness();
            bridge.shutdown();
            match witness.wait_acknowledged(Duration::from_secs(15)) {
                StopProof::Acknowledged => {}
                other => {
                    proofs.push(other);
                    unresolved.push(bridge);
                }
            }
        }
        if unresolved.is_empty() {
            return;
        }
        let dir = self
            .dir
            .take()
            .expect("tempdir present until retained or removed");
        let location = dir.path().to_path_buf();
        RETAINED
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(Retained {
                _bridges: unresolved,
                _dir: dir,
            });
        report_fault(format!("cleanup could not acknowledge the child {proofs:?}; owner and {location:?} are RETAINED"));
    }
}

pub(super) fn real_observer(r: &HarnessHostRuntime) -> Arc<RuntimeEventObserver> {
    Arc::new(RuntimeEventObserver {
        events: r.events.clone(),
        store: r.store.clone(),
        commit_health: r.commit_health.clone(),
        artifacts: r.artifacts.clone(),
        artifact_recovery_complete: r.artifact_recovery_complete.clone(),
        artifact_recovery_gate: r.artifact_recovery_gate.clone(),
        user_id: "user-1".into(),
        diagnostics: r.diagnostics.clone(),
        scoped_sessions: r.scoped_sessions.clone(),
        scoped_session_watchers: r.scoped_session_watchers.clone(),
        retired_scoped_sessions: r.retired_scoped_sessions.clone(),
        background_liveness: r.background_liveness.clone(),
        worker_capability_revoker: r.worker_capability_revoker.clone(),
        canvas_mcp: r.canvas_mcp.clone(),
    })
}

// Field order matters: `runtime` (and its strong bridge Arc) drops first, `core` last.
pub(super) struct Fixture {
    pub(super) runtime: Arc<HarnessHostRuntime>,
    pub(super) grants: Arc<Grants>,
    pub(super) sink: Arc<Sink>,
    pub(super) core: Cleanup,
}

impl Fixture {
    pub(super) fn spawn_bridge(&self) -> Arc<HarnessHostBridge> {
        let observer = real_observer(&self.runtime);
        let bridge = HarnessHostBridge::spawn(
            self.core.path(),
            ChildProcessRegistry::new(),
            observer,
            HarnessHostLaunchConfig::default(),
        )
        .unwrap();
        self.core.adopt(Arc::new(bridge))
    }

    pub(super) fn stop_facts(&self, session: &str) -> StopProof {
        self.runtime
            .scoped_sessions
            .lock()
            .unwrap()
            .get(session)
            .and_then(|slot| slot.canvas.as_ref().and_then(|canvas| canvas.stop.clone()))
            .expect("witness captured at commit")
            .proof()
    }
}

pub(super) fn fixture() -> Fixture {
    use std::os::unix::fs::PermissionsExt;
    let core = Cleanup::new();
    let source = HOST.replace("__PROTOCOL__", &HARNESS_PROTOCOL_VERSION.to_string());
    for path in ["node_modules/.bin/tsx", "dist/harness-host/main.js"] {
        let file = core.path().join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, &source).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let (grants, sink) = (Arc::new(Grants::default()), Arc::new(Sink::default()));
    let mut capabilities = HarnessRuntimeCapabilities::detached();
    capabilities.canvas_mcp = grants.clone();
    capabilities.events = sink.clone();
    let runtime = Arc::new(HarnessHostRuntime::with_capabilities(
        Arc::new(Store::open_in_memory().unwrap()),
        core.path().join("data"),
        None,
        "test".into(),
        capabilities,
    ));
    *grants.runtime.lock().unwrap() = Some(Arc::downgrade(&runtime));
    let fixture = Fixture {
        runtime,
        grants,
        sink,
        core,
    };
    let bridge = fixture.spawn_bridge();
    *fixture.runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    fixture
}

pub(super) fn far() -> CanvasStartControl {
    CanvasStartControl::new(Instant::now() + Duration::from_secs(30))
}

pub(super) fn open(f: &Fixture, control: CanvasStartControl) -> CanvasOpenRequest {
    CanvasOpenRequest {
        account: account(),
        subscriber: SubscriberId::from_authorized_host_id("native-1".into()),
        thread_id: "thread-1".into(),
        project_id: "project-1".into(),
        run_id: "run-1".into(),
        harness_id: "codex".into(),
        model_id: None,
        worktree_path: f.core.path().to_string_lossy().into_owned(),
        control,
        gate: Arc::new(|| Ok(())),
    }
}

pub(super) fn lines(f: &Fixture, name: &str) -> Vec<Value> {
    std::fs::read_to_string(f.core.path().join(name))
        .unwrap_or_default()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

pub(super) fn events(f: &Fixture, state: &str) -> usize {
    f.sink
        .0
        .lock()
        .unwrap()
        .iter()
        .filter(|(name, payload)| name == "canvas_harness_cleanup" && payload["state"] == state)
        .count()
}

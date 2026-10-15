//! Process-free helpers for the Canvas admission and clearing tests: real runtime, real slot map, and
//! small recording structs that implement the real port traits. No stand-in owner.
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

use super::super::*;
use crate::auth_session::AccountLease;
use crate::SubscriberId;

#[derive(Default)]
pub(super) struct Grants {
    pub(super) issued: Mutex<Vec<CanvasMcpGrantRequest>>,
    pub(super) revoked: Mutex<Vec<String>>,
    pub(super) fail: AtomicBool,
    pub(super) observed: Mutex<Vec<(bool, bool)>>,
    pub(super) watch: Mutex<
        Option<(
            Weak<HarnessHostRuntime>,
            CanvasMcpGrantRequest,
            CanvasStartControl,
        )>,
    >,
}

impl CanvasMcpCapabilityPort for Grants {
    fn issue(&self, request: CanvasMcpGrantRequest) -> Result<String, ServiceError> {
        if self.fail.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(ServiceError::new("scoped_session_capacity", "full", true));
        }
        self.issued.lock().unwrap().push(request);
        Ok("A".repeat(43))
    }

    fn revoke_session(&self, id: &str) {
        // Order evidence: at callback time the slot is already invalid AND the shared control is dead.
        if let Some((weak, request, control)) = self.watch.lock().unwrap().clone() {
            let admitted = weak
                .upgrade()
                .is_some_and(|runtime| runtime.canvas_session_is_admitted(&request));
            self.observed
                .lock()
                .unwrap()
                .push((admitted, control.is_live()));
        }
        self.revoked.lock().unwrap().push(id.to_owned());
    }
}

#[derive(Default)]
pub(super) struct Events(pub(super) Mutex<Vec<(String, Value)>>);

impl EventSink for Events {
    fn publish(&self, _: EventScope, event: &str, payload: Value) {
        self.0.lock().unwrap().push((event.to_owned(), payload));
    }
}

pub(super) fn runtime(grants: Arc<Grants>, events: Arc<Events>) -> Arc<HarnessHostRuntime> {
    let root = std::env::temp_dir().join(format!("exec-canvas-admission-{}", Uuid::new_v4()));
    let mut capabilities = HarnessRuntimeCapabilities::detached();
    capabilities.canvas_mcp = grants;
    capabilities.events = events;
    Arc::new(HarnessHostRuntime::with_capabilities(
        Arc::new(Store::open_in_memory().unwrap()),
        root,
        None,
        "test".into(),
        capabilities,
    ))
}

pub(super) fn plain() -> Arc<HarnessHostRuntime> {
    runtime(Arc::default(), Arc::default())
}

pub(super) fn request(session: &str) -> CanvasMcpGrantRequest {
    CanvasMcpGrantRequest {
        account: AccountLease {
            user_id: "user-1".into(),
            epoch: 7,
        },
        thread_id: "thread-1".into(),
        project_id: "project-1".into(),
        run_id: "run-1".into(),
        harness_session_id: session.into(),
    }
}

pub(super) fn live() -> CanvasStartControl {
    CanvasStartControl::new(Instant::now() + Duration::from_secs(30))
}

pub(super) fn slot(
    project: &str,
    kind: ScopedSessionKind,
    phase: Option<CanvasPhase>,
) -> ScopedSessionOwnership {
    ScopedSessionOwnership {
        user_id: "user-1".into(),
        owner_id: format!("canvas:{project}"),
        harness_id: "codex".into(),
        kind,
        pending_decisions: HashMap::new(),
        canvas: phase.map(|phase| {
            let mut binding = CanvasBinding::starting(
                7,
                "thread-1".into(),
                project.into(),
                "run-1".into(),
                SubscriberId::from_authorized_host_id("native-1".into()),
                live(),
            );
            binding.phase = phase;
            binding
        }),
    }
}

pub(super) fn insert(runtime: &HarnessHostRuntime, id: &str, owner: ScopedSessionOwnership) {
    runtime
        .scoped_sessions
        .lock()
        .unwrap()
        .insert(id.into(), owner);
}

pub(super) fn open_request(harness: &str, control: CanvasStartControl) -> CanvasOpenRequest {
    CanvasOpenRequest {
        account: AccountLease {
            user_id: "user-1".into(),
            epoch: 7,
        },
        subscriber: SubscriberId::from_authorized_host_id("native-1".into()),
        thread_id: "thread-1".into(),
        project_id: "project-1".into(),
        run_id: "run-1".into(),
        harness_id: harness.into(),
        model_id: None,
        worktree_path: std::env::temp_dir().to_string_lossy().into_owned(),
        control,
        gate: Arc::new(|| Ok(())),
    }
}

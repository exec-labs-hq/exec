//! Shared fixture. Specification tests of the NEW registry port (not fail-before-fix proofs). Real types only: the hub's
//! `CanvasScope`/`CapabilityAuthority`, the real `HarnessHostRuntime` reached only through the registry's
//! `Weak`, slots inserted into its real `scoped_sessions` map, and two tiny structs implementing the real
//! `Clock` and `AuthSessionPort` traits. Lock discipline is PROVEN, not asserted: the fake clock and
//! account call back into `registry.revoke_session` (which takes the registry mutex); if any registry
//! lock were held across those calls the test would deadlock.
pub(super) use std::collections::HashMap;
pub(super) use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
pub(super) use std::sync::{Arc, Mutex, Weak};
pub(super) use std::time::{Duration, Instant};

pub(super) use exec_domain::auth_session::{AccountError, AccountLease, AuthSessionPort};
pub(super) use exec_domain::harness_host::runtime::{
    CanvasBinding, CanvasMcpCapabilityPort, CanvasMcpGrantRequest, CanvasStartControl,
    HarnessHostRuntime, HarnessRuntimeCapabilities, ScopedSessionKind, ScopedSessionOwnership,
};
pub(super) use exec_domain::{Clock, SubscriberId};
pub(super) use exec_mcp_hub::{CanvasScope, CapabilityAuthority};

pub(super) use crate::mcp::CanvasGrants;

pub(super) type Hook = Mutex<Option<Box<dyn Fn() + Send + Sync>>>;

pub(super) struct Clk {
    pub(super) now: AtomicI64,
    pub(super) on_read: Hook,
}

impl Clock for Clk {
    fn now_millis(&self) -> i64 {
        if let Some(hook) = &*self.on_read.lock().unwrap() {
            hook();
        }
        self.now.load(Ordering::SeqCst)
    }
}

pub(super) struct Account {
    pub(super) epoch: AtomicU64,
    pub(super) signed_in: AtomicBool,
    pub(super) on_require: Hook,
}

impl AuthSessionPort for Account {
    fn current_account(&self) -> Result<Option<AccountLease>, AccountError> {
        if let Some(hook) = &*self.on_require.lock().unwrap() {
            hook();
        }
        Ok(self.signed_in.load(Ordering::SeqCst).then(|| AccountLease {
            user_id: "user-1".into(),
            epoch: self.epoch.load(Ordering::SeqCst),
        }))
    }
}

pub(super) struct World {
    pub(super) grants: Arc<CanvasGrants>,
    pub(super) runtime: Arc<HarnessHostRuntime>,
    pub(super) account: Arc<Account>,
    pub(super) clock: Arc<Clk>,
    pub(super) _root: tempfile::TempDir,
}

pub(super) fn account() -> Arc<Account> {
    Arc::new(Account {
        epoch: AtomicU64::new(7),
        signed_in: AtomicBool::new(true),
        on_require: Mutex::new(None),
    })
}

pub(super) fn world_with(lifetime_ms: Option<i64>) -> World {
    let account = account();
    let clock = Arc::new(Clk {
        now: AtomicI64::new(1_000),
        on_read: Mutex::new(None),
    });
    let grants = match lifetime_ms {
        Some(ms) => CanvasGrants::with_lifetime_ms(account.clone(), clock.clone(), ms),
        None => CanvasGrants::new(account.clone(), clock.clone()),
    };
    let root = tempfile::tempdir().unwrap();
    let mut capabilities = HarnessRuntimeCapabilities::detached();
    capabilities.canvas_mcp = grants.clone();
    let runtime = Arc::new(HarnessHostRuntime::with_capabilities(
        Arc::new(exec_domain::store::Store::open_in_memory().unwrap()),
        root.path().join("a"),
        None,
        "test".into(),
        capabilities,
    ));
    assert!(grants.bind_runtime(Arc::downgrade(&runtime)));
    assert!(
        !grants.bind_runtime(Arc::downgrade(&runtime)),
        "a second bind is ignored"
    );
    World {
        grants,
        runtime,
        account,
        clock,
        _root: root,
    }
}

pub(super) fn world() -> World {
    world_with(None)
}

pub(super) fn request(session: &str, project: &str) -> CanvasMcpGrantRequest {
    CanvasMcpGrantRequest {
        account: AccountLease {
            user_id: "user-1".into(),
            epoch: 7,
        },
        thread_id: "thread-1".into(),
        project_id: project.into(),
        run_id: "run-1".into(),
        harness_session_id: session.into(),
    }
}

/// A live Starting slot through the public constructor (cross-crate: `stop` and `prompted` are crate-private).
pub(super) fn reserve(w: &World, session: &str, project: &str) -> CanvasMcpGrantRequest {
    let binding = CanvasBinding::starting(
        7,
        "thread-1".into(),
        project.into(),
        "run-1".into(),
        SubscriberId::from_authorized_host_id("native-1".into()),
        CanvasStartControl::new(Instant::now() + Duration::from_secs(60)),
    );
    w.runtime.scoped_sessions.lock().unwrap().insert(
        session.into(),
        ScopedSessionOwnership {
            user_id: "user-1".into(),
            owner_id: format!("canvas:{project}"),
            harness_id: "codex".into(),
            kind: ScopedSessionKind::Canvas,
            pending_decisions: HashMap::new(),
            canvas: Some(binding),
        },
    );
    request(session, project)
}

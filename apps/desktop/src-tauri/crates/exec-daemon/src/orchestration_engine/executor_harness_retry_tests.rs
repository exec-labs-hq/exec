//! Console retry through canonical launch/bind, at the native request boundary.

use super::*;
use crate::orchestration_engine::executor_managed::StoreManagedExecutor;
use crate::orchestration_engine::executor_select::SwarmExecutors;
use crate::orchestration_engine::tests::{item, setup, NOW};
use crate::orchestration_engine::OrchestrationEngine;
use exec_domain::event_sink::NullEventSink;
use exec_domain::harness_host::protocol::{HarnessFilePolicy, SessionCreateRequest};
use exec_domain::orchestration::retry_worker;
use exec_domain::orchestration::types::OrchestrationAccess;
use exec_domain::store::orchestration::AdmissionLimits;

struct NativeBoundary {
    store: Arc<Store>,
    tokens: Mutex<HashMap<String, String>>,
    creates: Mutex<Vec<SessionCreateRequest>>,
}

impl ManagedExecutor for NativeBoundary {
    fn create_session(
        &self,
        req: &ManagedLaunchRequest,
        now: i64,
    ) -> Result<String, ExecutorError> {
        StoreManagedExecutor::new(self.store.clone()).create_session(req, now)
    }

    fn bind_token(&self, cid: &str, token: Option<&str>) {
        self.tokens
            .lock()
            .unwrap()
            .insert(cid.into(), token.unwrap().into());
    }

    fn deliver_prompt(&self, cid: &str, _: &str, now: i64) -> Result<(), ExecutorError> {
        let (_, request, _) = build_session_create(&self.store, &self.tokens, cid)?;
        let scope = self
            .store
            .verify_conversation_capability(request.mcp_token.as_deref().unwrap(), now)
            .unwrap()
            .unwrap();
        assert_eq!(scope.orchestration, OrchestrationAccess::Member);
        let path: String = self.store.lock_connection().unwrap().query_row(
            "SELECT w.path FROM orchestration_workers w JOIN orchestration_worker_attempts a ON a.worker_id=w.id AND a.generation=w.current_generation WHERE a.child_conversation_id=?1",
            [&scope.conversation_id], |r| r.get(0),
        ).unwrap();
        assert_eq!(path, "/root/retry");
        self.creates.lock().unwrap().push(request);
        Ok(())
    }

    fn is_quiescent(&self, _: &str) -> Result<bool, ExecutorError> {
        Ok(true)
    }
    fn stop_session(&self, _: &str, _: bool) -> Result<(), ExecutorError> {
        Ok(())
    }
}

#[tokio::test]
async fn console_retry_first_native_request_keeps_worker_scope_and_policy() {
    let h = setup();
    let receipt = h
        .service
        .delegate(
            &h.root_conv,
            &exec_domain::orchestration::service::DelegateRequest {
                items: vec![item("retry", "inspect")],
                window: None,
            },
            NOW,
        )
        .unwrap();
    let worker = receipt.receipts[0].worker_id.clone();
    h.store
        .settle_worker_attempt(&worker, 1, "failed", Some("spawn_failed"), NOW + 1)
        .unwrap();
    h.store.lock_connection().unwrap().execute(
        "UPDATE orchestration_workers SET isolation='worktree', child_worktree_path='/tmp/retry-child' WHERE id=?1",
        [&worker],
    ).unwrap();
    let role = h.store.worker_snapshot_role(&worker).unwrap().unwrap();
    let started = retry_worker(
        &NullEventSink,
        &h.service,
        h.store.clone(),
        "user-1".into(),
        worker.clone(),
        role,
        AdmissionLimits {
            delegation_enabled: true,
            max_active_workers: 16,
            max_active_mutation_workers: 16,
        },
        0,
    )
    .await
    .unwrap();
    assert!(started.conversation_id.is_none());
    let native = Arc::new(NativeBoundary {
        store: h.store.clone(),
        tokens: Mutex::new(HashMap::new()),
        creates: Mutex::new(Vec::new()),
    });
    let engine = OrchestrationEngine::new(
        h.store.clone(),
        h.service.clone(),
        SwarmExecutors::new(native.clone(), h.terminal.clone()),
        None,
    );
    assert_eq!(engine.launch_pass(NOW + 2).unwrap(), 1);
    assert!(native.creates.lock().unwrap().is_empty());
    assert_eq!(engine.bind_pass(NOW + 3).unwrap(), 1);
    let requests = native.creates.lock().unwrap();
    assert_eq!(requests.len(), 1);
    let request = &requests[0];
    assert_eq!(request.worktree_path, "/tmp/retry-child");
    assert_eq!(request.file_policy, Some(HarnessFilePolicy::ReadOnly));
    let identity = h
        .store
        .orchestration_peek(&request.session_id)
        .unwrap()
        .unwrap();
    assert_eq!(identity.worker_id, worker);
    assert_eq!(
        h.store
            .worker_scope("user-1", &worker)
            .unwrap()
            .unwrap()
            .generation,
        2
    );
}

use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

use super::super::service::{AgentRuntime, OrchestrationService};
use crate::event_sink::NullEventSink;
use crate::store::orchestration::send_fixture::bound_swarm;
use crate::store::orchestration::AdmissionLimits;
#[derive(Default)]
struct Wake(AtomicUsize);
impl AgentRuntime for Wake {
    fn sweep_stops(&self) {}
    fn settle_stops(&self) {}
    fn wake_engine(&self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

#[tokio::test]
async fn console_retry_leaves_session_creation_to_the_canonical_engine() {
    let swarm = bound_swarm();
    swarm.exec(
        "UPDATE orchestration_worker_attempts SET state='failed', ended_at_ms=2 WHERE worker_id=?1",
        [&swarm.a.id],
    );
    swarm.exec(
        "UPDATE orchestration_workers SET state='failed', isolation='worktree',
         child_worktree_path='/tmp/exec-retry-child'
         WHERE id=?1",
        [&swarm.a.id],
    );
    let mut role = super::super::builtins::built_in_roles()
        .into_iter()
        .find(|role| role.slug == "reviewer")
        .unwrap();
    role.candidates[0].harness_id = "codex".into();
    let (mut ports, _) = super::super::service_fixture::ports(&swarm.store);
    let wake = Arc::new(Wake::default());
    ports.runtime = wake.clone();
    let service = OrchestrationService::new(swarm.store.clone(), ports);
    let conversations = swarm.count("SELECT COUNT(*) FROM conversations");
    let result = super::retry_worker(
        &NullEventSink,
        &service,
        swarm.store.clone(),
        "user-1".into(),
        swarm.a.id.clone(),
        role,
        AdmissionLimits {
            delegation_enabled: true,
            max_active_workers: 16,
            max_active_mutation_workers: 16,
        },
        0,
    )
    .await;
    assert!(
        result.is_ok(),
        "retry must admit without contacting the harness: {result:?}"
    );
    assert!(result.unwrap().conversation_id.is_none());
    assert_eq!(wake.0.load(Ordering::SeqCst), 1);
    let scope = swarm
        .store
        .worker_scope("user-1", &swarm.a.id)
        .unwrap()
        .unwrap();
    assert_eq!(scope.generation, 2);
    assert_eq!(scope.attempt_state, "admitting");
    assert_eq!(
        swarm.count("SELECT COUNT(*) FROM conversations"),
        conversations
    );
}

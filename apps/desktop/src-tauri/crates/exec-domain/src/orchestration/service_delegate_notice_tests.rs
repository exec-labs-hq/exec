//! Accepted rows become visible before startup, including work that must wait.
use std::sync::{Arc, Barrier, Mutex};

use super::delegate::ReceiptState;
use super::refusal::ServiceRefusal;
use super::role_resolver::{EligibilityView, RoleDirectory};
use super::service::{
    AgentRuntime, DelegateRequest, DelegationSettings, DelegationSources, OrchestrationService,
    Ports,
};
use super::service_delegate_fixture::{delegation, role, writer, ROOT_CONVERSATION};
use super::service_fixture::FakeSources;
use crate::store::orchestration::{message_fixture::NOW, Audience};
use crate::store::Store;

struct Notices {
    store: Arc<Store>,
    seen: Mutex<Vec<(String, i64, i64)>>,
}

impl AgentRuntime for Notices {
    fn sweep_stops(&self) {}
    fn settle_stops(&self) {}
    fn notify_changed(&self, run: &str) {
        // Re-enter the actual ledger after the transaction returned: the notice
        // must expose committed rows and cannot run while admission holds its lock.
        let counts = self.store.lock_connection().unwrap().query_row(
            "SELECT (SELECT COUNT(*) FROM orchestration_workers WHERE name IN ('visible','queued','same')),
                    (SELECT COUNT(*) FROM orchestration_queued_requests WHERE name IN ('visible','queued','same'))",
            [], |row| Ok((row.get(0)?, row.get(1)?)),
        ).unwrap();
        self.seen
            .lock()
            .unwrap()
            .push((run.into(), counts.0, counts.1));
    }
}

struct Sources {
    inner: Arc<FakeSources>,
    directory_barrier: Option<Arc<Barrier>>,
}

impl DelegationSources for Sources {
    fn settings(&self, audience: &Audience) -> Result<DelegationSettings, ServiceRefusal> {
        self.inner.settings(audience)
    }
    fn directory(&self, audience: &Audience) -> Result<RoleDirectory, ServiceRefusal> {
        if let Some(barrier) = &self.directory_barrier {
            barrier.wait();
        }
        self.inner.directory(audience)
    }
    fn eligibility(&self, audience: &Audience) -> Result<EligibilityView, ServiceRefusal> {
        self.inner.eligibility(audience)
    }
}

fn fixture(concurrent: bool) -> (OrchestrationService, Arc<Notices>, String) {
    let d = delegation();
    let notices = Arc::new(Notices {
        store: d.swarm.store.clone(),
        seen: Mutex::new(Vec::new()),
    });
    let service = OrchestrationService::new(
        d.swarm.store,
        Ports {
            sources: Arc::new(Sources {
                inner: d.sources,
                directory_barrier: concurrent.then(|| Arc::new(Barrier::new(2))),
            }),
            runtime: notices.clone(),
            worktrees: d.fakes.worktrees,
        },
    );
    (service, notices, d.swarm.run_id)
}

#[test]
fn freshly_accepted_work_is_announced_after_commit_before_an_engine_tick() {
    let (service, notices, run) = fixture(false);
    let reply = service
        .delegate(
            ROOT_CONVERSATION,
            &DelegateRequest {
                items: vec![role("visible", "reviewer")],
                window: None,
            },
            NOW,
        )
        .unwrap();
    assert_eq!(reply.receipts[0].state, ReceiptState::Starting);
    assert_eq!(*notices.seen.lock().unwrap(), [(run, 1, 0)]);
}

#[test]
fn queued_only_acceptance_is_announced_without_a_startup_or_parent_turn_event() {
    let (service, notices, run) = fixture(false);
    service
        .delegate(
            ROOT_CONVERSATION,
            &DelegateRequest {
                items: vec![writer("visible")],
                window: None,
            },
            NOW,
        )
        .unwrap();
    notices.seen.lock().unwrap().clear();
    let reply = service
        .delegate(
            ROOT_CONVERSATION,
            &DelegateRequest {
                items: vec![writer("queued")],
                window: None,
            },
            NOW + 1,
        )
        .unwrap();
    assert_eq!(reply.receipts[0].state, ReceiptState::Queued);
    assert_eq!(*notices.seen.lock().unwrap(), [(run, 1, 1)]);
}

#[test]
fn an_unchanged_replay_and_a_refusal_announce_nothing() {
    let (service, notices, _) = fixture(false);
    let request = DelegateRequest {
        items: vec![role("visible", "reviewer")],
        window: None,
    };
    service.delegate(ROOT_CONVERSATION, &request, NOW).unwrap();
    notices.seen.lock().unwrap().clear();
    service
        .delegate(ROOT_CONVERSATION, &request, NOW + 1)
        .unwrap();
    assert!(service
        .delegate(
            ROOT_CONVERSATION,
            &DelegateRequest {
                items: vec![role("refused", "missing-role")],
                window: None,
            },
            NOW + 2
        )
        .is_err());
    assert!(notices.seen.lock().unwrap().is_empty());
}

#[test]
fn concurrent_preflight_freshness_cannot_announce_the_transactional_replay() {
    let (service, notices, run) = fixture(true);
    let workers = (0..2)
        .map(|_| {
            let service = service.clone();
            std::thread::spawn(move || {
                service
                    .delegate(
                        ROOT_CONVERSATION,
                        &DelegateRequest {
                            items: vec![role("same", "reviewer")],
                            window: None,
                        },
                        NOW,
                    )
                    .unwrap()
            })
        })
        .collect::<Vec<_>>();
    let replies = workers
        .into_iter()
        .map(|worker| worker.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(
        replies[0].receipts[0].worker_id,
        replies[1].receipts[0].worker_id
    );
    assert_eq!(*notices.seen.lock().unwrap(), [(run, 1, 0)]);
}

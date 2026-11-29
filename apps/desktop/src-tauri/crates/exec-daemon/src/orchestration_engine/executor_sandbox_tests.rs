use exec_domain::orchestration::delegate_item::DelegateItem;
use exec_domain::orchestration::service::DelegateRequest;

use super::tests::{item, setup, Harness, NOW};
use super::worker_issuer;

fn delegate_one(h: &Harness, item: DelegateItem) -> String {
    h.service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![item],
                window: None,
            },
            NOW,
        )
        .unwrap()
        .receipts[0]
        .worker_id
        .clone()
}

#[test]
fn sandbox_worker_without_a_sandbox_executor_never_uses_the_host() {
    let h = setup();
    let worker = delegate_one(&h, item("sandbox_first", "Review the fixture"));
    h.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET isolation_mode='sandbox_per_run', sandbox_profile='default'
         WHERE id=(SELECT run_id FROM orchestration_workers WHERE id=?1)",
            [&worker],
        )
        .unwrap();

    assert_eq!(h.engine.launch_pass(NOW + 1).unwrap(), 0);
    assert!(h.managed.created.lock().unwrap().is_empty());
}

#[test]
fn sandbox_worker_checkout_binds_only_to_the_current_attempt_and_owner() {
    use exec_domain::store::orchestration::{Bind, SandboxWorkerPlacement};

    let h = setup();
    let worker = delegate_one(&h, item("placement", "Review the named fixture"));
    assert_eq!(h.engine.launch_pass(NOW + 1).unwrap(), 1);
    let req = h.managed.created.lock().unwrap()[0].clone();
    let cid = req.conversation_id.as_str();
    h.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET isolation_mode = 'sandbox_per_run', sandbox_profile = 'default'
             WHERE id = ?1",
            [&h.run_id],
        )
        .unwrap();
    assert!(h
        .store
        .orchestration_isolated_workspace("user-1", cid)
        .is_err());
    let bound =
        worker_issuer::bind_and_issue(&h.store, &worker, req.generation, cid, None, true, NOW + 2)
            .unwrap();
    assert!(matches!(bound, Bind::Bound { secret: Some(_) }));
    let placement = |generation| SandboxWorkerPlacement {
        user_id: "user-1",
        thread_id: "thread-1",
        run_id: &h.run_id,
        worker_id: &worker,
        generation,
        conversation_id: cid,
        path: "/tmp/exec-test/worker/workspace",
    };
    assert!(h
        .store
        .orchestration_record_sandbox_workspace(placement(req.generation + 1))
        .is_err());
    h.store
        .orchestration_record_sandbox_workspace(placement(req.generation))
        .unwrap();
    let scope = h
        .store
        .orchestration_isolated_workspace("user-1", cid)
        .unwrap()
        .unwrap();
    assert_eq!(scope.path, "/tmp/exec-test/worker/workspace");
    assert_eq!(scope.thread_id, "thread-1");
    assert!(h
        .store
        .orchestration_isolated_workspace("different-user", cid)
        .is_err());
    assert!(h
        .store
        .orchestration_isolated_workspace("user-1", &h.root_conv)
        .unwrap()
        .is_none());
}

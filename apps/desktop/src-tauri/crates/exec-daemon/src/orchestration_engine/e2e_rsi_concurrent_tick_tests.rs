//! Two engines over one store (the background sweeper and the MCP runtime each build one)
//! must never launch the same isolated worker twice.

use serde_json::json;

use super::e2e_fixture::E2e;
use super::{OrchestrationEngine, SwarmExecutors};

#[test]
fn concurrent_ticks_from_two_engines_launch_each_rsi_worker_once() {
    let e2e = E2e::new();
    let second = OrchestrationEngine::new(
        e2e.store.clone(),
        e2e.engine.service().clone(),
        SwarmExecutors::new(e2e.managed.clone(), e2e.terminal.clone()),
        Some(e2e.roots.worktrees.clone()),
    );
    let names = ["race_a", "race_b", "race_c", "race_d"];
    let items: Vec<_> = names
        .iter()
        .map(
            |n| json!({"name": n, "role": "implementer", "task": "Race.", "isolation": "worktree"}),
        )
        .collect();
    let reply = e2e
        .root()
        .call("orchestration_delegate", json!({ "items": items }));
    assert_eq!(reply["totals"]["accepted"], names.len(), "{reply}");

    let (first, other) = (e2e.engine.clone(), second);
    let a = std::thread::spawn(move || first.tick(super::e2e_fixture::now()).unwrap());
    let b = std::thread::spawn(move || other.tick(super::e2e_fixture::now()).unwrap());
    a.join().unwrap();
    b.join().unwrap();

    for name in names {
        let state = e2e.worker_column(&format!("/root/{name}"), "w.state");
        assert_ne!(state, "failed", "{name} lost a launch race");
        let path = e2e.worker_column(&format!("/root/{name}"), "w.child_worktree_path");
        assert!(!path.is_empty(), "{name} has no recorded worktree");
    }
}

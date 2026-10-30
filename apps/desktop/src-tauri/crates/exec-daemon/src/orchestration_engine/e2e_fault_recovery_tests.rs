//! Tier 1: crashes and dropped connections, recovered from the ledger and the disk.

use std::collections::HashSet;
use std::thread;
use std::time::{Duration, Instant};

use exec_domain::orchestration::worktree_swarm::sweep_orphaned_rsi_dirs;
use exec_mcp_protocol::limits::MAX_SESSIONS;
use serde_json::{json, Value};

use super::delivery_pump::INTERRUPT_UNCERTAIN_NOTE;
use super::e2e_fixture::{git, now, write, E2e, McpAgentClient};

fn wt_item(name: &str) -> Value {
    json!({"name": name, "role": "implementer", "task": "Race.", "isolation": "worktree"})
}

fn rsi_runs(e2e: &E2e) -> Vec<String> {
    std::fs::read_dir(e2e.roots.worktrees.join(".rsi"))
        .map(|dir| {
            dir.flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default()
}

#[test]
fn e2e_daemon_crash_mid_rsi_round_sweeps_orphans_and_recovers_ledger() {
    let e2e = E2e::new();
    let mut root = e2e.root();
    let names = ["opt_a", "opt_b", "opt_c", "opt_d"];
    let items: Vec<Value> = names.iter().map(|n| wt_item(n)).collect();
    root.call("orchestration_delegate", json!({"items": items}));
    e2e.tick();
    let stray = e2e.roots.worktrees.join(".rsi/run_gone/w_x/src/lib.rs");
    write(&stray, "left behind\n");
    assert_eq!(git(&e2e.parent, &["worktree", "list"]).lines().count(), 5);

    // The reboot passes change nothing for a round whose workers are still live.
    let live = e2e.store.orchestration_runs_with_worktrees().unwrap();
    assert_eq!(
        sweep_orphaned_rsi_dirs(&e2e.roots, &live).unwrap(),
        1,
        "only the folder no worker owns"
    );
    assert!(!stray.exists());
    assert_eq!(rsi_runs(&e2e), vec![e2e.run_id.clone()]);

    // A saved failure is not native stop proof. A reboot must retain the
    // worktrees and stop obligation while their write leases remain.
    let root_id = e2e.worker_column("/root", "w.id");
    let preview = e2e.store.stop_preview("user-1", &root_id).unwrap();
    e2e.store
        .begin_stop_operation("user-1", &root_id, &preview.tree_version, now())
        .unwrap();
    e2e.store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE orchestration_workers SET state = 'failed' WHERE isolation = 'worktree';
             UPDATE orchestration_worker_attempts
             SET state = 'failed', failure_code = 'quiescence_unconfirmed', ended_at_ms = 1
             WHERE worker_id IN (SELECT id FROM orchestration_workers WHERE isolation = 'worktree');",
        )
        .unwrap();
    assert_eq!(e2e.engine.service().reap_worktrees(now()).unwrap(), 0);
    let retained = e2e.store.orchestration_runs_with_worktrees().unwrap();
    assert_eq!(sweep_orphaned_rsi_dirs(&e2e.roots, &retained).unwrap(), 0);
    assert_eq!(git(&e2e.parent, &["worktree", "list"]).lines().count(), 5);
    assert_eq!(e2e.store.pending_stop_operations().unwrap().len(), 1);

    // The native executor confirms teardown on the resumed stop pass. Only
    // then may the exact-generation leases and targeted worktrees be removed.
    e2e.engine.close_pass(now()).unwrap();
    assert!(e2e.store.pending_stop_operations().unwrap().is_empty());
    let retained = e2e.store.orchestration_runs_with_worktrees().unwrap();
    assert!(!retained.contains(&e2e.run_id));
    sweep_orphaned_rsi_dirs(&e2e.roots, &retained).unwrap();
    assert!(rsi_runs(&e2e).is_empty(), "no .rsi folder remains");
    assert_eq!(git(&e2e.parent, &["worktree", "list"]).lines().count(), 1);
    e2e.engine.reconcile_pass(now()).unwrap();
}

#[test]
fn e2e_crash_after_interrupt_claim_never_double_interrupts_on_reboot() {
    let e2e = E2e::new();
    let mut root = e2e.root();
    root.call(
        "orchestration_delegate",
        json!({"items": [{"name": "map_a", "role": "investigator", "task": "Look."}]}),
    );
    e2e.tick();
    e2e.managed.prompts.lock().unwrap().clear();
    let sent = root.call("orchestration_send", json!({"to": "/root/map_a", "kind": "directive", "text": "Pivot now.", "interrupt": true, "key": "i1"}));
    assert!(sent.get("code").is_none(), "{sent}");
    // The daemon stopped the turn, then died before typing the directive.
    {
        let conn = e2e.store.lock_connection().unwrap();
        conn.execute("UPDATE orchestration_messages SET interrupt_started_at_ms = ?1, claim_token = 'claim-old-1', claimed_at_ms = 1 WHERE kind = 'directive'", [now() - 600_000]).unwrap();
    }
    e2e.engine.delivery_pump_pass(now()).unwrap();
    assert!(
        e2e.managed.stopped.lock().unwrap().is_empty(),
        "no second interrupt after a reboot"
    );
    let prompts = e2e.managed.prompts.lock().unwrap().clone();
    assert_eq!(prompts.len(), 1, "{prompts:?}");
    assert!(prompts[0].1.contains("Pivot now.") && prompts[0].1.contains(INTERRUPT_UNCERTAIN_NOTE));
    let uncertain: i64 = e2e
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT delivery_uncertain FROM orchestration_messages WHERE kind = 'directive'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(uncertain, 1);
}

#[test]
fn e2e_dropped_result_reply_replays_receipt_under_readback_capability() {
    let e2e = E2e::new();
    let mut root = e2e.root();
    root.call(
        "orchestration_delegate",
        json!({"items": [{"name": "map_a", "role": "investigator", "task": "Look."}]}),
    );
    e2e.tick();
    let token = e2e.worker_token("/root/map_a");
    let result =
        json!({"to": "parent", "kind": "result", "outcome": "ok", "text": "Done", "key": "res-1"});
    McpAgentClient::connect(&e2e.socket, &token).fire("orchestration_send", result.clone());
    let deadline = Instant::now() + Duration::from_secs(10);
    while e2e.worker_column("/root/map_a", "w.turn_phase") != "settling" {
        assert!(Instant::now() < deadline, "the result never committed");
        thread::sleep(Duration::from_millis(20));
    }
    let mut again = McpAgentClient::connect(&e2e.socket, &token);
    assert_eq!(
        again.tool_names(),
        ["orchestration_send"],
        "a finished worker keeps only the send"
    );
    let replay = again.call("orchestration_send", result);
    assert_eq!(replay["replayed"], true, "{replay}");
    let refused = again.request(
        "tools/call",
        json!({"name": "orchestration_status", "arguments": {}}),
    );
    assert_eq!(
        refused["result"]["structuredContent"]["code"], "not_allowed",
        "{refused}"
    );
}

#[test]
fn e2e_256_parked_orchestration_wait_calls_never_starve_browser_or_canvas_tools() {
    let e2e = E2e::new();
    let parked = MAX_SESSIONS - 1;
    let waiters: Vec<_> = (0..parked)
        .map(|_| {
            let mut client = e2e.root();
            thread::spawn(move || client.call("orchestration_wait", json!({"timeoutMs": 3000})))
        })
        .collect();
    thread::sleep(Duration::from_millis(500));
    let mut active = e2e.root();
    let started = Instant::now();
    for _ in 0..20 {
        let status = active.call("orchestration_status", json!({}));
        assert_ne!(status["code"], "busy", "{status}");
        assert!(status.get("code").is_none(), "{status}");
    }
    assert!(
        started.elapsed() < Duration::from_secs(4),
        "ordinary calls stay fast beside {parked} parked waits"
    );
    let ended: HashSet<String> = waiters
        .into_iter()
        .map(|w| {
            w.join().unwrap()["reason"]
                .as_str()
                .unwrap_or("none")
                .to_owned()
        })
        .collect();
    assert!(ended.contains("timeout"), "{ended:?}");
}

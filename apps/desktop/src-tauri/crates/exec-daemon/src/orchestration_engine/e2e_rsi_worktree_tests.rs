//! Tier 1: an RSI Swarm over a real `mcp.sock`, real git worktrees, and copy-on-write seeding.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use super::e2e_fixture::{git, refusal_code, write, E2e, McpAgentClient, LIB_V1};

fn wt_item(name: &str) -> Value {
    json!({"name": name, "role": "implementer", "task": format!("Optimize {name}."), "isolation": "worktree"})
}

fn child(e2e: &E2e, name: &str) -> PathBuf {
    PathBuf::from(e2e.worker_column(&format!("/root/{name}"), "w.child_worktree_path"))
}

fn finish(e2e: &E2e, name: &str, body: &str, metric: u64) {
    let dir = child(e2e, name);
    write(&dir.join("src/lib.rs"), body);
    let reply = e2e.worker(&format!("/root/{name}")).call(
        "orchestration_send",
        json!({"to": "parent", "kind": "result", "outcome": "ok", "text": format!("{name} done"),
               "metrics": {"p99_ns": metric}, "key": format!("res-{name}")}),
    );
    assert!(reply.get("code").is_none(), "{reply}");
    e2e.tick();
}

fn rsi_dir(e2e: &E2e) -> PathBuf {
    e2e.roots.worktrees.join(".rsi")
}

fn bytes_under(dir: &Path) -> u64 {
    std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .map(|e| {
                    if e.path().is_dir() {
                        bytes_under(&e.path())
                    } else {
                        e.metadata().map(|m| m.len()).unwrap_or(0)
                    }
                })
                .sum()
        })
        .unwrap_or(0)
}

fn spawn(e2e: &E2e, root: &mut McpAgentClient, names: &[&str]) {
    let items: Vec<Value> = names.iter().map(|n| wt_item(n)).collect();
    let reply = root.call("orchestration_delegate", json!({"items": items}));
    assert_eq!(reply["totals"]["accepted"], names.len(), "{reply}");
    e2e.tick();
}

#[test]
fn e2e_rsi_swarm_four_parallel_worktrees_apfs_cow_and_winner_promotion() {
    let e2e = E2e::new();
    let mut root = e2e.root();
    let names = ["opt_a", "opt_b", "opt_c", "opt_d"];
    spawn(&e2e, &mut root, &names);
    let parent_lib = std::fs::read_to_string(e2e.parent.join("src/lib.rs")).unwrap();
    for (slot, name) in names.iter().enumerate() {
        let dir = child(&e2e, name);
        assert!(dir.starts_with(rsi_dir(&e2e).join(&e2e.run_id)), "{dir:?}");
        assert_eq!(
            std::fs::read_to_string(dir.join("src/lib.rs")).unwrap(),
            parent_lib,
            "the uncommitted edit is seeded"
        );
        for file in [
            "package.json",
            ".exec/plans/PLAN-1-demo/plan.md",
            "canvases/hero/canvas.json",
            "artifacts/bench/index.html",
            ".env.local",
        ] {
            assert!(dir.join(file).is_file(), "{name} lacks {file}");
        }
        assert_eq!(
            e2e.worker_column(&format!("/root/{name}"), "w.port_offset"),
            ((slot + 1) * 10).to_string()
        );
    }
    let leases: i64 = e2e
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(DISTINCT worktree_key) FROM worktree_write_leases",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(leases, 4, "each racer holds its own lease");

    for (i, name) in names.iter().enumerate() {
        finish(&e2e, name, &format!("{LIB_V1}// {name}\n"), 100 + i as u64);
    }
    write(
        &child(&e2e, "opt_b").join("canvases/hero/canvas.json"),
        "{\"v\":2}\n",
    );
    write(
        &child(&e2e, "opt_b").join("artifacts/bench/index.html"),
        "<p>v2</p>\n",
    );
    assert_eq!(
        std::fs::read_to_string(e2e.parent.join("src/lib.rs")).unwrap(),
        parent_lib,
        "the parent is untouched"
    );
    for name in names {
        assert_eq!(
            e2e.worker_column(&format!("/root/{name}"), "w.result_commit_sha")
                .len(),
            40
        );
    }

    let promoted = root.call(
        "orchestration_lease",
        json!({"action": "promote", "winnerPath": "/root/opt_b"}),
    );
    assert!(promoted.get("code").is_none(), "{promoted}");
    let lib = std::fs::read_to_string(e2e.parent.join("src/lib.rs")).unwrap();
    assert!(
        lib.contains("// opt_b") && !lib.contains("// opt_a"),
        "{lib}"
    );
    assert_eq!(
        bytes_under(&rsi_dir(&e2e).join(&e2e.run_id)),
        0,
        "every child worktree is gone"
    );
    assert_eq!(git(&e2e.parent, &["worktree", "list"]).lines().count(), 1);
    assert_ne!(e2e.worker_column("/root/opt_b", "w.promoted_at_ms"), "");
}

#[test]
fn e2e_rsi_multi_round_lineage_from_historical_base_commit_sha() {
    let e2e = E2e::new();
    let mut root = e2e.root();
    spawn(&e2e, &mut root, &["gen1_a", "gen1_b"]);
    finish(&e2e, "gen1_a", &format!("{LIB_V1}// gen1_a\n"), 5);
    finish(&e2e, "gen1_b", &format!("{LIB_V1}// gen1_b\n"), 6);
    let base = e2e.worker_column("/root/gen1_b", "w.result_commit_sha");
    let promoted = root.call(
        "orchestration_lease",
        json!({"action": "promote", "winnerPath": "/root/gen1_a"}),
    );
    assert!(promoted.get("code").is_none(), "{promoted}");
    assert!(!child(&e2e, "gen1_b").exists(), "round one is pruned");

    let mut next = wt_item("gen2_a");
    next["baseCommitSha"] = json!(base);
    let reply = root.call("orchestration_delegate", json!({"items": [next]}));
    assert_eq!(reply["totals"]["accepted"], 1, "{reply}");
    e2e.tick();
    let lib = std::fs::read_to_string(child(&e2e, "gen2_a").join("src/lib.rs")).unwrap();
    assert!(
        lib.contains("// gen1_b") && !lib.contains("// gen1_a"),
        "{lib}"
    );
}

#[test]
fn e2e_rsi_child_worktree_recursion_guard_vs_shared_sub_swarm() {
    let e2e = E2e::new();
    let mut root = e2e.root();
    let lead = json!({"name": "rsi_lead", "task": "Lead.", "isolation": "worktree",
        "spec": {"instructions": "Lead the race.", "agent": "codex", "mutation": "mutating", "canDelegate": true}});
    root.call("orchestration_delegate", json!({"items": [lead]}));
    e2e.tick();
    let lead_dir = child(&e2e, "rsi_lead");
    let mut lead_client = e2e.worker("/root/rsi_lead");
    let nested = lead_client.call(
        "orchestration_delegate",
        json!({"items": [wt_item("nested")]}),
    );
    assert_eq!(
        refusal_code(&nested),
        "nested_worktree_not_allowed",
        "{nested}"
    );
    let worktrees = git(&e2e.parent, &["worktree", "list"]).lines().count();
    assert_eq!(worktrees, 2, "only the lead's worktree exists");

    let shared = json!([
        {"name": "profiler", "role": "investigator", "task": "Profile."},
        {"name": "patcher", "role": "implementer", "task": "Patch.", "dependsOn": ["profiler"]}
    ]);
    let reply = lead_client.call("orchestration_delegate", json!({"items": shared}));
    assert_eq!(reply["totals"]["accepted"], 2, "{reply}");
    e2e.tick();
    let created = e2e.managed.created.lock().unwrap().clone();
    let profiler = created.last().expect("the helper was launched");
    assert_eq!(
        profiler.worktree_override.as_deref(),
        Some(lead_dir.to_str().unwrap()),
        "helpers share the lead's worktree"
    );
}

#[test]
fn e2e_rsi_promotion_conflict_preserves_winner_worktree_and_commits() {
    let e2e = E2e::new();
    let mut root = e2e.root();
    spawn(&e2e, &mut root, &["opt_a"]);
    finish(&e2e, "opt_a", &LIB_V1.replace("    1", "    2"), 9);
    let commit = e2e.worker_column("/root/opt_a", "w.result_commit_sha");
    write(
        &e2e.parent.join("src/lib.rs"),
        &LIB_V1.replace("    1", "    3"),
    );

    let refused = root.call(
        "orchestration_lease",
        json!({"action": "promote", "winnerPath": "/root/opt_a"}),
    );
    assert_eq!(refusal_code(&refused), "promotion_conflict", "{refused}");
    assert!(
        child(&e2e, "opt_a").join("src/lib.rs").is_file(),
        "the winner's worktree is kept"
    );
    assert_eq!(
        e2e.worker_column("/root/opt_a", "w.result_commit_sha"),
        commit
    );
    assert!(git(&child(&e2e, "opt_a"), &["cat-file", "-t", &commit]).contains("commit"));
    assert!(std::fs::read_to_string(e2e.parent.join("src/lib.rs"))
        .unwrap()
        .contains("    3"));
}

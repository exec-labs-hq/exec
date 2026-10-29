//! End-to-end tests for Scheduled Loops (`RunTrigger::Schedule`) wired with Swarm
//! (`isolation: "shared"` Normal Swarm and `isolation: "worktree"` RSI Swarm) and
//! the 3-tier decision instructions over a real `mcp.sock`.

use std::path::PathBuf;

use exec_domain::loops::schedule::{Schedule, ScheduleState, ALL_WEEKDAYS};
use exec_domain::loops::settings::{LoopSettings, PlanPolicy};
use exec_domain::loops::LoopSlug;
use exec_domain::runs::{RunOutcome, RunPhase};
use exec_domain::store::loops::{CreateUnscheduledLoop, LoopScheduleAdmission, LoopScheduleUpdate};
use exec_domain::store::runs::RunTrigger;
use serde_json::json;

use super::e2e_fixture::{git, now, refusal_code, write, E2e, McpAgentClient, LIB_V1, USER};
use super::worker_issuer::issue_loop_run_delegate_capability;

/// Create a scheduled Loop on `repo-1`, admit its scheduled occurrence via `admit_loop`,
/// claim and bind its started session (`claim_run_job` + `bind_started_run_job`), and
/// connect its coding agent to the real `mcp.sock`.
fn start_scheduled_loop_run(
    e2e: &E2e,
    loop_id: &str,
    slug_str: &str,
    goal: &str,
    thread_id: &str,
    conv_id: &str,
) -> (String, McpAgentClient) {
    let now_ms = now();
    let base_ms = now_ms - 86_400_000;
    e2e.store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('{thread_id}','repo-1','{USER}','Scheduled Loop',1,1,1,'main','{p}');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('{conv_id}','{thread_id}','{USER}','Scheduled Loop','codex','generated',1,1);",
            p = e2e.parent.display()
        ))
        .unwrap();

    let slug = LoopSlug::parse(slug_str).unwrap();
    let record = e2e
        .store
        .create_unscheduled_loop(&CreateUnscheduledLoop {
            id: loop_id,
            user_id: USER,
            organization_id: "",
            repository_id: "repo-1",
            slug: &slug,
            name: slug_str,
            goal,
            now_ms: base_ms,
        })
        .unwrap();
    // Keep the next occurrence clear of the reserved shutdown margin at every UTC hour.
    let schedule_time = chrono::DateTime::from_timestamp_millis(now_ms + 12 * 60 * 60 * 1000)
        .unwrap()
        .format("%H:%M")
        .to_string();
    let schedule = Schedule {
        times: vec![schedule_time],
        weekdays: ALL_WEEKDAYS,
        timezone: "UTC".into(),
    };
    let configured = e2e
        .store
        .set_loop_schedule(
            USER,
            &record.id,
            LoopScheduleUpdate {
                settings: LoopSettings {
                    harness_id: Some("codex".into()),
                    plan_policy: PlanPolicy::None,
                    ..LoopSettings::default()
                },
                expected_version: record.version,
                schedule: &schedule,
                state: ScheduleState::Enabled,
                time_limit_seconds: 1_800,
                now_ms: base_ms,
            },
        )
        .unwrap();

    let scheduled_for_ms = configured.next_due_at_ms.expect("next due time");
    let LoopScheduleAdmission::Admitted(admitted) = e2e
        .store
        .admit_loop(USER, &record.id, scheduled_for_ms, now_ms - 10)
        .unwrap()
    else {
        panic!("scheduled Loop occurrence must be admitted");
    };
    assert_eq!(admitted.trigger, RunTrigger::Schedule);

    let claimed = e2e
        .store
        .claim_run_job(USER, "loop-engine-1", now_ms - 8)
        .unwrap()
        .expect("scheduled run job is claimable");
    assert_eq!(claimed.run.id, admitted.id);

    let token = issue_loop_run_delegate_capability(
        &e2e.store,
        USER,
        thread_id,
        &claimed.run.id,
        conv_id,
        now_ms - 6,
    )
    .unwrap();
    let started = e2e
        .store
        .bind_started_run_job(
            USER,
            &claimed.run.id,
            &claimed.worker_id,
            claimed.fence,
            thread_id,
            conv_id,
            now_ms - 4,
        )
        .unwrap()
        .expect("scheduled run job binds to started conversation");
    assert_eq!(started.phase, RunPhase::Running);
    (started.id, McpAgentClient::connect(&e2e.socket, &token))
}

#[test]
fn e2e_scheduled_loop_simple_goal_completes_without_spawning_swarm() {
    let e2e = E2e::with_loops_provider();
    let (run_id, mut loop_agent) = start_scheduled_loop_run(
        &e2e,
        "loop-simple",
        "daily-version-check",
        "Check src/lib.rs and confirm answer() returns 1.",
        "thread-loop-simple",
        "conv-loop-simple",
    );

    assert!(
        loop_agent.instructions.contains(
            "Never delegate simple tasks; use orchestration_delegate isolation=shared by default to split work, and isolation=worktree (up to 4 from /root) only to race ideas on the same files."
        ),
        "missing 3-tier decision boundary in instructions: {}",
        loop_agent.instructions
    );

    let tools = loop_agent.tool_names();
    for expected in [
        "loop_status",
        "loop_history",
        "loop_report",
        "orchestration_catalog",
        "orchestration_delegate",
        "orchestration_status",
        "orchestration_wait",
        "orchestration_lease",
    ] {
        assert!(tools.contains(&expected.to_string()), "missing {expected}");
    }

    let status = loop_agent.call("loop_status", json!({}));
    assert_eq!(status["run"]["number"], 1, "{status}");
    assert!(status["loop"]["goal"]
        .as_str()
        .unwrap_or_default()
        .contains("Check src/lib.rs"));

    let report = loop_agent.call(
        "loop_report",
        json!({"status": "achieved", "summary": "Verified src/lib.rs directly without spawning any swarm workers."}),
    );
    assert_eq!(report["accepted"], true, "{report}");
    assert_eq!(report["next"], "stop", "{report}");
    let settled = e2e.store.run(USER, &run_id).unwrap().unwrap();
    assert_eq!(settled.phase, RunPhase::Settled);
    assert_eq!(settled.outcome, Some(RunOutcome::Succeeded));
}

#[test]
fn e2e_scheduled_loop_delegates_normal_and_rsi_swarm_promotes_and_reports_achieved() {
    let e2e = E2e::with_loops_provider();
    let (run_id, mut loop_agent) = start_scheduled_loop_run(
        &e2e,
        "loop-swarm",
        "nightly-perf-evolution",
        "Audit the module and race two competing optimizations on src/lib.rs.",
        "thread-loop-swarm",
        "conv-loop-swarm",
    );

    let shared_items = json!([
        {"name": "audit_api", "role": "investigator", "isolation": "shared", "task": "Map public functions in src/lib.rs."},
        {"name": "audit_tests", "role": "reviewer", "isolation": "shared", "task": "Check test coverage."}
    ]);
    let delegated_shared =
        loop_agent.call("orchestration_delegate", json!({"items": shared_items}));
    assert_eq!(delegated_shared["totals"]["accepted"], 2);
    e2e.tick();

    let premature = loop_agent.call(
        "loop_report",
        json!({"status": "achieved", "summary": "Too early"}),
    );
    assert_eq!(refusal_code(&premature), "children_outstanding");

    for name in ["audit_api", "audit_tests"] {
        let mut worker = e2e.worker(&format!("/root/{name}"));
        let msg = json!({"to": "parent", "kind": "result", "outcome": "ok", "text": format!("{name} ok"), "key": format!("k-{name}")});
        assert!(worker.call("orchestration_send", msg).get("code").is_none());
    }

    let rsi_items = json!([
        {"name": "idea_const", "role": "implementer", "isolation": "worktree", "task": "Const-fold answer()."},
        {"name": "idea_inline", "role": "implementer", "isolation": "worktree", "task": "Inline answer() with fast path."}
    ]);
    let delegated_rsi = loop_agent.call("orchestration_delegate", json!({"items": rsi_items}));
    assert_eq!(delegated_rsi["totals"]["accepted"], 2);
    e2e.tick();

    for (name, body, p99) in [
        ("idea_const", format!("{LIB_V1}// idea_const\n"), 180_u64),
        (
            "idea_inline",
            format!("{LIB_V1}// idea_inline winner\n"),
            95_u64,
        ),
    ] {
        let wt_dir =
            PathBuf::from(e2e.worker_column(&format!("/root/{name}"), "w.child_worktree_path"));
        write(&wt_dir.join("src/lib.rs"), &body);
        let mut worker = e2e.worker(&format!("/root/{name}"));
        let msg = json!({"to": "parent", "kind": "result", "outcome": "ok", "text": format!("{name} benchmarked"), "metrics": {"p99_ns": p99, "tests_passed": true}, "key": format!("k-{name}")});
        assert!(worker.call("orchestration_send", msg).get("code").is_none());
    }

    let promote =
        json!({"action": "promote", "winnerPath": "/root/idea_inline", "reason": "95ns vs 180ns"});
    assert!(loop_agent
        .call("orchestration_lease", promote)
        .get("code")
        .is_none());
    let parent_lib = std::fs::read_to_string(e2e.parent.join("src/lib.rs")).unwrap();
    assert!(parent_lib.contains("// idea_inline winner"));
    assert_eq!(git(&e2e.parent, &["worktree", "list"]).lines().count(), 1);

    let report = loop_agent.call(
        "loop_report",
        json!({"status": "achieved", "summary": "Promoted idea_inline (95ns p99).", "report": "## Nightly Perf\n- `idea_inline`: 95ns"}),
    );
    assert_eq!(report["accepted"], true, "{report}");
    assert_eq!(report["next"], "stop", "{report}");
    let settled = e2e.store.run(USER, &run_id).unwrap().unwrap();
    assert_eq!(settled.phase, RunPhase::Settled);
    assert_eq!(settled.outcome, Some(RunOutcome::Succeeded));
    let root_state: (String, String) = e2e
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state, COALESCE(status_state, '') FROM orchestration_workers WHERE run_id=?1 AND parent_worker_id IS NULL",
            [&run_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(root_state, ("completed".into(), "ready".into()));
}

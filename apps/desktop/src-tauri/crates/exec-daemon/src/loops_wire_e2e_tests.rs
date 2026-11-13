//! End-to-end wire integration tests for Loops over a real `execd` Unix socket.
//!
//! Exercises multi-client local socket concurrency, live `exec://loops-changed`
//! event delivery, schedule validation, manual & resumed pursuit admission,
//! idempotent request replay, optimistic version conflicts, and archiving.

mod session_wire;
mod support;

use std::time::Duration;

use exec_domain::loops::failure::{PauseCode, PauseFacts};
use serde_json::{json, Value};

use support::{op_error_code, LiveDaemon};

#[test]
fn secondary_local_client_seed_and_disconnect_streams_live_loop_events_without_unbinding_desktop_shell(
) {
    let env = LiveDaemon::boot();
    let desktop = env.connect("user-1");
    let events = desktop.take_events().expect("desktop event stream");
    desktop.subscribe("sub-desktop").expect("subscribe desktop");

    {
        let cli = env.connect("user-1");
        cli.call(
            "loop_save",
            json!({
                "action": "create",
                "repository_id": "repo-1",
                "name": "Tokyo midnight audit",
                "goal": "Verify index parity across shards.",
                "schedule": { "times": ["00:00", "12:00"], "weekdays": 127, "timezone": "Asia/Tokyo" },
                "time_limit_seconds": 1800,
                "settings": { "harnessId": "codex", "modelId": null, "effort": null, "planPolicy": "none", "deleteWorkspaceOnAchieved": true }
            }),
            "seed-1",
            5_000,
        )
        .expect("create scheduled loop from secondary client");
        cli.call(
            "loop_save",
            json!({
                "action": "create",
                "repository_id": "repo-1",
                "name": "Manual qualification gate",
                "goal": "Run qualification checks on demand.",
                "schedule": null,
                "time_limit_seconds": 900,
                "settings": { "harnessId": "codex", "modelId": null, "effort": null, "planPolicy": "agent", "deleteWorkspaceOnAchieved": false }
            }),
            "seed-2",
            5_000,
        )
        .expect("create manual loop from secondary client");
    }

    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    let mut saw_loops_changed = false;
    while std::time::Instant::now() < deadline {
        if let Ok(event) = events.recv_timeout(Duration::from_millis(200)) {
            if event.name == "exec://loops-changed" {
                saw_loops_changed = true;
                break;
            }
        }
    }
    assert!(
        saw_loops_changed,
        "desktop must receive exec://loops-changed"
    );

    let listed = desktop
        .call("loop_list", json!({}), "list-after-cli-close", 5_000)
        .expect("desktop channel remains authorized after secondary socket closes");
    let items = listed.as_array().expect("loop_list returns array");
    assert_eq!(items.len(), 2);
    assert!(env
        .worktree
        .join(".exec/loops/verify-index-parity-across-shards/brief.md")
        .is_file());
    assert!(env
        .worktree
        .join(".exec/loops/run-qualification-checks-on-demand/brief.md")
        .is_file());
}

#[test]
fn full_loop_pursuit_pause_resume_version_conflict_and_archive_over_local_socket() {
    let env = LiveDaemon::boot();
    let client = env.connect("user-1");

    let bad_tz = client
        .call(
            "loop_save",
            json!({
                "action": "create",
                "repository_id": "repo-1",
                "name": "Invalid Zone",
                "goal": "Check validation.",
                "schedule": { "times": ["09:00"], "weekdays": 127, "timezone": "Mars/Olympus" },
                "time_limit_seconds": 900
            }),
            "bad-tz",
            5_000,
        )
        .expect_err("unknown timezone must be rejected");
    assert_eq!(op_error_code(bad_tz), "invalid_request");

    client
        .call(
            "loop_save",
            json!({
                "action": "create",
                "repository_id": "repo-1",
                "name": "Dependency drift",
                "goal": "Audit outdated crates.",
                "schedule": { "times": ["09:00"], "weekdays": 31, "timezone": "UTC" },
                "time_limit_seconds": 1800,
                "settings": { "harnessId": "codex", "modelId": null, "effort": null, "planPolicy": "none", "deleteWorkspaceOnAchieved": true }
            }),
            "create-loop",
            5_000,
        )
        .expect("create loop");

    let loop_row = client
        .call("loop_list", json!({}), "list-1", 5_000)
        .unwrap()[0]
        .clone();
    let loop_id = loop_row["loopId"].as_str().unwrap().to_owned();
    let version = loop_row["version"].as_i64().unwrap();

    let admitted: Value = client
        .call(
            "loop_run_start",
            json!({ "loop_id": loop_id, "request_id": "req-start-1" }),
            "start-1",
            5_000,
        )
        .expect("manual run start");
    assert_eq!(admitted["admitted"], true);
    let run_1 = admitted["runId"].as_str().unwrap().to_owned();

    let replayed: Value = client
        .call(
            "loop_run_start",
            json!({ "loop_id": loop_id, "request_id": "req-start-1" }),
            "start-1-replay",
            5_000,
        )
        .expect("idempotent start replay");
    assert_eq!(replayed["runId"].as_str(), Some(run_1.as_str()));

    env.store
        .pause_pursuit(
            "user-1",
            &run_1,
            PauseCode::Blocked,
            &PauseFacts {
                subject: Some("Codex".into()),
                error: Some("Found two candidate registries.".into()),
                ..PauseFacts::default()
            },
            Some("Which registry should receive the canary publish?"),
            1_700_000_050_000,
        )
        .expect("pause pursuit awaiting human answer");

    let detail = client
        .call("loop_get", json!({ "loop_id": loop_id }), "get-1", 5_000)
        .unwrap();
    assert_eq!(detail["runs"]["items"].as_array().unwrap().len(), 1);
    let pursuit_id = detail["runs"]["items"][0]["pursuitId"]
        .as_str()
        .unwrap()
        .to_owned();

    let run_page = client
        .call(
            "loop_run_get",
            json!({ "loop_id": loop_id, "run_id": run_1 }),
            "run-get-1",
            5_000,
        )
        .unwrap();
    assert_eq!(run_page["pause"]["awaitingInput"], true);
    assert_eq!(run_page["resume"]["messageRequired"], true);

    let missing_answer = client
        .call(
            "loop_run_start",
            json!({ "loop_id": loop_id, "resume_pursuit_id": pursuit_id, "request_id": "req-empty" }),
            "resume-empty",
            5_000,
        )
        .expect_err("resuming awaiting_input without message must be rejected");
    assert_eq!(op_error_code(missing_answer), "invalid_request");

    let resumed = client
        .call(
            "loop_run_start",
            json!({
                "loop_id": loop_id,
                "resume_pursuit_id": pursuit_id,
                "request_id": "req-resume-1",
                "message": "Publish to staging registry A."
            }),
            "resume-1",
            5_000,
        )
        .unwrap();
    assert_eq!(resumed["admitted"], true);
    let run_2 = resumed["runId"].as_str().unwrap().to_owned();
    assert_ne!(run_2, run_1);

    let updated_run_1 = client
        .call(
            "loop_run_get",
            json!({ "loop_id": loop_id, "run_id": run_1 }),
            "run-get-2",
            5_000,
        )
        .unwrap();
    assert_eq!(
        updated_run_1["run"]["resumedBy"].as_str(),
        Some(run_2.as_str())
    );

    let conflict = client
        .call(
            "loop_save",
            json!({
                "action": "update",
                "loop_id": loop_id,
                "expected_version": version,
                "name": "Dependency drift",
                "goal": "Audit outdated crates.",
                "schedule": { "times": ["09:00"], "weekdays": 31, "timezone": "UTC" },
                "state": "paused",
                "time_limit_seconds": 1800
            }),
            "stale-update",
            5_000,
        )
        .expect_err("stale expected_version after system pause must conflict");
    assert_eq!(op_error_code(conflict), "loop_version_conflict");

    let latest_version = client
        .call("loop_list", json!({}), "list-2", 5_000)
        .unwrap()[0]["version"]
        .as_i64()
        .unwrap();
    client
        .call(
            "loop_archive",
            json!({ "loop_id": loop_id, "expected_version": latest_version }),
            "archive-1",
            5_000,
        )
        .expect("archive loop");
    let after_archive = client
        .call("loop_list", json!({}), "list-3", 5_000)
        .unwrap();
    assert_eq!(after_archive.as_array().unwrap().len(), 0);
}

use exec_domain::orchestration::service::DelegateRequest;
use exec_domain::orchestration::terminal::Activity;
use exec_domain::store::orchestration::{open_questions_to, StopMode};
use serde_json::json;

use super::terminal_test_support::{cand, custom_role, delegate_role};
use super::tests::{pinned, result_msg, setup, NOW};

#[test]
fn role_with_terminal_primary_launches_the_terminal_agent() {
    let h = setup();
    h.sources.custom_roles.lock().unwrap().push(custom_role(
        "term_role",
        "use terminal",
        vec![cand(0, "terminal", "terminal:curated:codex")],
    ));
    delegate_role(&h, &h.root_conv, "term_1", "term_role", "inspect cli", NOW);
    h.engine.tick(NOW + 1).unwrap();
    let spawned = h.terminal.spawned.lock().unwrap();
    assert_eq!(spawned.len(), 1);
    assert_eq!(spawned[0].agent_id, "terminal:curated:codex");
    assert!(spawned[0].mcp_token.is_some());
}

#[test]
fn terminal_prompt_too_long_reports_agent_not_ready_not_a_silent_worker() {
    let h = setup();
    h.sources.custom_roles.lock().unwrap().push(custom_role(
        "term_role",
        &"i".repeat(3_500),
        vec![cand(0, "terminal", "terminal:curated:codex")],
    ));
    let wid = delegate_role(
        &h,
        &h.root_conv,
        "term_long",
        "term_role",
        &"t".repeat(7_500),
        NOW,
    );
    let c = "x".repeat(2_000);
    let deps = serde_json::to_string(&vec![
        json!({"name": "d1", "outcome": "ok", "text": c}),
        json!({"name": "d2", "outcome": "ok", "text": c}),
        json!({"name": "d3", "outcome": "ok", "text": c}),
        json!({"name": "d4", "outcome": "ok", "text": c}),
    ])
    .unwrap();
    h.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET dependency_inputs_json=?2 WHERE id=?1",
            (&wid, &deps),
        )
        .unwrap();
    h.engine.tick(NOW + 1).unwrap();
    assert_eq!(h.terminal.spawned.lock().unwrap().len(), 0);
    let code: Option<String> = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT failure_code FROM orchestration_worker_attempts WHERE worker_id=?1",
            (&wid,),
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(code.as_deref(), Some("agent_not_ready"));
}

#[test]
fn terminal_pre_start_failure_falls_through_to_the_next_candidate() {
    let h = setup();
    h.sources.custom_roles.lock().unwrap().push(custom_role(
        "fallback-role",
        "do it",
        vec![cand(0, "terminal", "droid"), cand(1, "managed", "codex")],
    ));
    h.terminal
        .fail_agents
        .lock()
        .unwrap()
        .insert("droid".into());
    delegate_role(&h, &h.root_conv, "fb", "fallback-role", "fall through", NOW);
    h.engine.tick(NOW + 1).unwrap();
    assert_eq!(h.managed.created.lock().unwrap().len(), 1);
    assert_eq!(h.managed.created.lock().unwrap()[0].agent_id, "codex");
}

#[test]
fn terminal_worker_settles_with_fallback_result_from_exit_and_screen_tail() {
    let h = setup();
    h.sources.custom_roles.lock().unwrap().push(custom_role(
        "droid-role",
        "use droid",
        vec![cand(0, "terminal", "droid")],
    ));
    let wid = delegate_role(&h, &h.root_conv, "obs", "droid-role", "run droid", NOW);
    h.engine.tick(NOW + 1).unwrap();
    h.engine
        .on_terminal_exit(
            &wid,
            1,
            Some(0),
            "All checks passed.\nSummary: green",
            NOW + 5,
        )
        .unwrap();
    let src: Option<String> = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT result_source FROM orchestration_messages WHERE about_worker_id=?1 AND kind='result'",
            (&wid,),
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(src.as_deref(), Some("fallback"));
}

#[test]
fn terminal_waiting_input_becomes_a_system_question_to_the_parent() {
    let h = setup();
    h.sources.custom_roles.lock().unwrap().push(custom_role(
        "droid-role",
        "use droid",
        vec![cand(0, "terminal", "droid")],
    ));
    let wid = delegate_role(
        &h,
        &h.root_conv,
        "waiter",
        "droid-role",
        "ask permission",
        NOW,
    );
    h.engine.tick(NOW + 1).unwrap();
    let act = h
        .engine
        .on_terminal_output(&wid, 1, "droid", "Do you want to proceed? (y/n)", NOW + 2)
        .unwrap();
    assert_eq!(act, Some(Activity::WaitingInput));
    let root_id: String = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT id FROM orchestration_workers WHERE run_id=?1 AND path='/root'",
            (&h.run_id,),
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        open_questions_to(&h.store.lock_connection().unwrap(), &root_id)
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn terminal_worker_stop_terminates_the_process_group_once() {
    let h = setup();
    h.sources.custom_roles.lock().unwrap().push(custom_role(
        "droid-role",
        "use droid",
        vec![cand(0, "terminal", "droid")],
    ));
    delegate_role(&h, &h.root_conv, "stop_me", "droid-role", "long cli", NOW);
    h.engine.tick(NOW + 1).unwrap();
    h.service
        .stop(&h.root_conv, "/root/stop_me", StopMode::Stop, NOW + 2)
        .unwrap();
    h.engine.close_pass(NOW + 3).unwrap();
    h.engine.close_pass(NOW + 4).unwrap();
    assert_eq!(h.terminal.terminated.lock().unwrap().len(), 1);
}

#[test]
fn mixed_tree_managed_parent_terminal_child_and_back() {
    let h = setup();
    h.sources.custom_roles.lock().unwrap().push(custom_role(
        "term-tools",
        "use terminal tools",
        vec![cand(0, "terminal", "terminal:curated:codex")],
    ));
    delegate_role(&h, &h.root_conv, "lead", "planner", "lead subtree", NOW);
    h.engine.tick(NOW + 1).unwrap();
    let lead_conv = h.managed.created.lock().unwrap()[0].conversation_id.clone();
    let t_wid = delegate_role(
        &h,
        &lead_conv,
        "tchild",
        "term-tools",
        "sub-terminal",
        NOW + 2,
    );
    h.engine.tick(NOW + 3).unwrap();
    h.service
        .send(
            &t_wid,
            &result_msg("tr-1", "terminal child done"),
            None,
            NOW + 4,
        )
        .unwrap();
    h.engine.tick(NOW + 5).unwrap();
    h.service
        .send(&lead_conv, &result_msg("lr-1", "lead done"), None, NOW + 6)
        .unwrap();
    h.engine.tick(NOW + 7).unwrap();
}

#[test]
fn broad_outage_breaker_does_not_mass_fail() {
    let h = setup();
    *h.managed.fail_next_outage.lock().unwrap() = 2;
    let req = DelegateRequest {
        items: vec![pinned("w1", "t1"), pinned("w2", "t2"), pinned("w3", "t3")],
        window: Some(3),
    };
    h.service.delegate(&h.root_conv, &req, NOW).unwrap();
    h.engine.tick(NOW + 1).unwrap();
    let admitting: i64 = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM orchestration_worker_attempts WHERE state='admitting'",
            (),
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(admitting, 2);
}

#[test]
fn snapshot_launch() {
    let h = setup();
    h.sources.custom_roles.lock().unwrap().push(custom_role(
        "snap-role",
        "Frozen instructions v1",
        vec![cand(0, "managed", "codex")],
    ));
    delegate_role(&h, &h.root_conv, "snap", "snap-role", "run frozen", NOW);
    h.sources.custom_roles.lock().unwrap().clear();
    h.engine.tick(NOW + 1).unwrap();
    assert!(h.managed.prompts.lock().unwrap()[0]
        .1
        .contains("Frozen instructions v1"));
}

#[test]
fn a_terminal_worker_that_reported_is_not_failed_when_exit_closes_it() {
    let h = setup();
    h.sources.custom_roles.lock().unwrap().push(custom_role(
        "droid-role",
        "use droid",
        vec![cand(0, "terminal", "droid")],
    ));
    let wid = delegate_role(&h, &h.root_conv, "reported", "droid-role", "review", NOW);
    h.engine.tick(NOW + 1).unwrap();
    h.service
        .send(&wid, &result_msg("rep-1", "all good"), None, NOW + 2)
        .unwrap();
    // The CLI stays interactive after reporting, so the engine closes it and the
    // process ends with a signal, not an exit code.
    h.engine
        .on_terminal_exit(&wid, 1, None, "idle prompt", NOW + 3)
        .unwrap();
    let (state, code): (String, Option<String>) = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT w.state, a.failure_code FROM orchestration_workers w
               JOIN orchestration_worker_attempts a ON a.worker_id = w.id
              WHERE w.id = ?1",
            (&wid,),
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!((state.as_str(), code), ("completed", None));
}

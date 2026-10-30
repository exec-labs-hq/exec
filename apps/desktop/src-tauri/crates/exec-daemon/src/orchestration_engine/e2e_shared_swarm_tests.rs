//! Tier 1: a Normal Swarm over a real `mcp.sock`, ledger, and git worktree.

use std::thread;
use std::time::{Duration, Instant};

use serde_json::json;

use exec_domain::orchestration::terminal::{Activity, PromptKind};

use super::e2e_fixture::{now, refusal_code, E2e};
use super::executor_terminal::set_terminal_prompt_state;

fn item(name: &str, role: &str) -> serde_json::Value {
    json!({"name": name, "role": role, "task": format!("Do {name}.")})
}

#[test]
fn e2e_single_agent_delegate_wait_and_result_over_mcp_socket() {
    let e2e = E2e::new();
    let mut root = e2e.root();
    let tools = root.tool_names();
    for tool in [
        "orchestration_catalog",
        "orchestration_delegate",
        "orchestration_wait",
    ] {
        assert!(
            tools.contains(&tool.to_string()),
            "{tool} missing from {tools:?}"
        );
    }
    let catalog = root.call("orchestration_catalog", json!({}));
    assert!(catalog["roles"].is_array(), "{catalog}");

    let receipt = root.call(
        "orchestration_delegate",
        json!({"items": [item("map_a", "investigator")]}),
    );
    assert_eq!(receipt["receipts"][0]["path"], "/root/map_a", "{receipt}");
    e2e.tick();
    assert_eq!(e2e.managed.prompts.lock().unwrap().len(), 1);
    assert!(e2e.managed.prompts.lock().unwrap()[0]
        .1
        .starts_with("EXEC WORKER BRIEF"));

    let started = Instant::now();
    let waiter = {
        let mut waiting = e2e.root();
        thread::spawn(move || waiting.call("orchestration_wait", json!({"timeoutMs": 15000})))
    };
    thread::sleep(Duration::from_millis(300));
    let mut worker = e2e.worker("/root/map_a");
    let sent = worker.call(
        "orchestration_send",
        json!({"to": "parent", "kind": "result", "outcome": "ok", "text": "Done", "key": "res-1"}),
    );
    assert!(sent.get("code").is_none(), "{sent}");
    let woke = waiter.join().unwrap();
    assert_eq!(woke["reason"], "message", "{woke}");
    assert!(started.elapsed() < Duration::from_secs(10));

    let status = root.call("orchestration_status", json!({}));
    assert!(status.to_string().contains("Done"), "{status}");
    e2e.tick();
    assert_eq!(e2e.worker_column("/root/map_a", "w.state"), "completed");
    assert_eq!(refusal_code(&status), "");
}

fn result(worker: &mut super::e2e_fixture::McpAgentClient, text: &str, key: &str) {
    let sent = worker.call(
        "orchestration_send",
        json!({"to": "parent", "kind": "result", "outcome": "ok", "text": text, "key": key}),
    );
    assert!(sent.get("code").is_none(), "{sent}");
}

#[test]
fn e2e_normal_swarm_parallel_readers_and_dependent_writer_pipeline() {
    let e2e = E2e::new();
    let mut root = e2e.root();
    let mut writer = item("apply_fix", "implementer");
    writer["dependsOn"] = json!(["map_a", "map_b", "map_c"]);
    let items = json!([
        item("map_a", "investigator"),
        item("map_b", "investigator"),
        item("map_c", "investigator"),
        writer
    ]);
    let receipt = root.call("orchestration_delegate", json!({"items": items}));
    assert_eq!(receipt["totals"]["accepted"], 4, "{receipt}");
    e2e.tick();
    assert_eq!(
        e2e.managed.prompts.lock().unwrap().len(),
        3,
        "the three readers run together"
    );
    assert_eq!(
        receipt["receipts"][3]["reasonCode"], "dependency_pending",
        "{receipt}"
    );

    for name in ["map_a", "map_b", "map_c"] {
        let mut worker = e2e.worker(&format!("/root/{name}"));
        result(
            &mut worker,
            &format!("summary of {name}"),
            &format!("r-{name}"),
        );
    }
    e2e.tick();
    let prompts = e2e.managed.prompts.lock().unwrap().clone();
    assert_eq!(
        prompts.len(),
        4,
        "the writer starts once every reader settled"
    );
    let opening = &prompts[3].1;
    assert!(opening.contains("INPUTS"), "{opening}");
    for name in ["map_a", "map_b", "map_c"] {
        assert!(opening.contains(&format!("summary of {name}")), "{opening}");
    }
    assert_eq!(e2e.worker_column("/root/apply_fix", "w.state"), "active");
    let leases: i64 = e2e
        .store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM worktree_write_leases", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(leases, 1, "one writer holds the parent worktree");
}

#[test]
fn e2e_hub_and_spoke_question_answer_live_steer_and_sibling_refusal() {
    let e2e = E2e::new();
    let mut root = e2e.root();
    root.call(
        "orchestration_delegate",
        json!({"items": [item("map_a", "investigator"), item("map_b", "investigator")]}),
    );
    e2e.tick();
    let mut a = e2e.worker("/root/map_a");
    let refused = a.call(
        "orchestration_send",
        json!({"to": "/root/map_b", "kind": "hint", "text": "hi", "key": "h1"}),
    );
    assert_eq!(refusal_code(&refused), "not_related", "{refused}");

    let asked = a.call(
        "orchestration_send",
        json!({"to": "parent", "kind": "question", "text": "Which file?", "key": "q1"}),
    );
    let question_id = asked["messageId"]
        .as_str()
        .or(asked["id"].as_str())
        .unwrap_or_default()
        .to_owned();
    assert!(!question_id.is_empty(), "{asked}");
    let answer = root.call("orchestration_send", json!({"to": "/root/map_a", "kind": "answer", "re": question_id, "text": "lib.rs", "key": "a1"}));
    assert!(answer.get("code").is_none(), "{answer}");
    let steer = root.call("orchestration_send", json!({"to": "/root/map_a", "kind": "directive", "text": "Stop and report.", "interrupt": true, "key": "d1"}));
    assert!(steer.get("code").is_none(), "{steer}");
    e2e.engine.delivery_pump_pass(now()).unwrap();
    let prompts = e2e.managed.prompts.lock().unwrap().clone();
    let delivered = prompts
        .iter()
        .any(|(_, text)| text.contains("| Stop and report."));
    let injected = e2e
        .managed
        .injected
        .lock()
        .unwrap()
        .iter()
        .any(|m| m.text.contains("| Stop and report."));
    assert!(
        delivered || injected,
        "the directive reaches the worker quoted line by line: {prompts:?}"
    );
    assert!(
        !e2e.managed.stopped.lock().unwrap().is_empty(),
        "an interrupt ends the running turn first"
    );
}

#[test]
fn e2e_terminal_worker_tier_t1_tools_and_tier_t2_observed_lane_d() {
    let e2e = E2e::new();
    e2e.add_role("curated", "terminal:curated:codex", false);
    e2e.add_role("observed", "droid", false);
    let mut root = e2e.root();
    root.call(
        "orchestration_delegate",
        json!({"items": [item("curated", "curated"), item("observed", "observed")]}),
    );
    e2e.tick();
    let spawned = e2e.terminal.spawned.lock().unwrap().clone();
    let curated = spawned
        .iter()
        .find(|s| s.agent_id == "terminal:curated:codex")
        .unwrap();
    let token = curated
        .mcp_token
        .clone()
        .expect("a tools terminal gets a token");
    let observed = spawned.iter().find(|s| s.agent_id == "droid").unwrap();
    assert!(
        observed.mcp_token.is_none(),
        "an observed terminal has no tools"
    );
    let mut tool_terminal = super::e2e_fixture::McpAgentClient::connect(&e2e.socket, &token);
    result(&mut tool_terminal, "terminal done", "tr1");

    let wid = e2e.worker_column("/root/observed", "w.id");
    set_terminal_prompt_state(
        &e2e.store,
        &wid,
        1,
        Activity::WaitingInput,
        PromptKind::Permission,
        now(),
    )
    .unwrap();
    let question: String = e2e
        .store
        .lock_connection()
        .unwrap()
        .query_row("SELECT message_id FROM orchestration_messages WHERE kind='question' ORDER BY run_seq DESC LIMIT 1", [], |r| r.get(0))
        .unwrap();
    let refused = root.call("orchestration_send", json!({"to": "/root/observed", "kind": "answer", "re": question, "text": "y", "key": "ans1"}));
    assert_eq!(refusal_code(&refused), "person_only", "{refused}");

    e2e.engine
        .on_terminal_output(&wid, 1, "droid", "done\n\u{2502} >", now())
        .unwrap();
    root.call(
        "orchestration_send",
        json!({"to": "/root/observed", "kind": "directive", "text": "inspect logs", "key": "dir1"}),
    );
    e2e.engine.delivery_pump_pass(now()).unwrap();
    let typed = e2e.terminal.typed_inputs.lock().unwrap().clone();
    assert_eq!(typed.len(), 1, "{typed:?}");
    assert!(typed[0].1.contains("inspect logs") && typed[0].1.ends_with('\r'));
}

#[test]
fn e2e_loop_run_including_pi_delegates_swarm_over_mcp_socket() {
    assert!(exec_domain::sessions::requirements::supports_exec_mcp("pi"));
    let e2e = E2e::new();
    e2e.store
        .lock_connection()
        .unwrap()
        .execute_batch("INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at) VALUES('conv-loop','thread-1','user-1','Loop','pi','generated',1,1);")
        .unwrap();
    let token = super::worker_issuer::issue_loop_run_delegate_capability(
        &e2e.store,
        "user-1",
        "thread-1",
        "run-loop",
        "conv-loop",
        now(),
    )
    .unwrap();
    let mut loop_agent = super::e2e_fixture::McpAgentClient::connect(&e2e.socket, &token);
    assert!(loop_agent
        .tool_names()
        .contains(&"orchestration_delegate".to_string()));
    let receipt = loop_agent.call(
        "orchestration_delegate",
        json!({"items": [item("child", "investigator")]}),
    );
    assert_eq!(receipt["totals"]["accepted"], 1, "{receipt}");
}

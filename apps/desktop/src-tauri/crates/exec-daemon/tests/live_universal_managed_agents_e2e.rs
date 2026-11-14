//! Live end-to-end verification of all 12 Managed Chat Agents over `execd.sock` + SQLite under stripped macOS GUI `env -i`.
mod live_universal_managed_agents_support;

use live_universal_managed_agents_support::{extract_op_err, wait_for_turn_settled, LiveQaDaemon};
use serde_json::json;

#[test]
#[ignore = "hits live local coding agent CLIs and vendor APIs; run explicitly during QA"]
fn live_all_12_managed_agents_over_execd_socket_and_sqlite() {
    let env = LiveQaDaemon::boot_for_project();
    let client = &env.client;
    let inv = client
        .call("harness_inventory", json!({}), "inv-all", 30_000)
        .expect("inventory");
    let items = inv["items"].as_array().expect("inventory items");
    assert_eq!(items.len(), 12, "expected all 12 managed chat agents");
    for item in items {
        assert_eq!(
            item["detected"], true,
            "expected detected=true under GUI env: {item}"
        );
    }
    let omp_models = client
        .call(
            "harness_models",
            json!({ "thread_id": "thread-1", "harness_id": "omp" }),
            "models-omp",
            25_000,
        )
        .expect("OMP harness_models must succeed under GUI env");
    let omp_list = omp_models["models"].as_array().expect("omp models array");
    assert!(
        !omp_list.is_empty(),
        "OMP must load models under stripped GUI env"
    );
    let omp_model_id = omp_list
        .iter()
        .find_map(|m| {
            m["id"]
                .as_str()
                .filter(|id| id.contains("gemini-2.5-flash"))
        })
        .or_else(|| {
            omp_list
                .iter()
                .find(|m| m["isDefault"] == true)
                .and_then(|m| m["id"].as_str())
        })
        .unwrap_or("google/gemini-2.5-flash")
        .to_owned();
    println!(
        "[LIVE DAEMON] omp models count = {} (picked {omp_model_id})",
        omp_list.len()
    );
    // 2. Verify Hermes models have sleek displayNames without 'OpenAI API ·'
    let hermes_models = client
        .call(
            "harness_models",
            json!({ "thread_id": "thread-1", "harness_id": "hermes" }),
            "models-hermes",
            25_000,
        )
        .expect("Hermes harness_models");
    let hermes_list = hermes_models["models"].as_array().expect("hermes models");
    println!(
        "[LIVE DAEMON] hermes sample models = {:?}",
        hermes_list
            .iter()
            .take(4)
            .map(|m| (&m["id"], &m["displayName"]))
            .collect::<Vec<_>>()
    );
    for m in hermes_list {
        let dn = m["displayName"].as_str().unwrap_or("");
        assert!(
            !dn.contains("OpenAI API ·"),
            "Hermes displayName must not contain 'OpenAI API ·', got {dn}"
        );
    }

    let roster: &[(&str, Option<&str>, Option<&str>, &str)] = &[
        ("copilot", Some("auto"), None, "expect_completed"),
        (
            "antigravity_cli",
            Some("gemini-4-argon"),
            Some("low"),
            "expect_completed",
        ),
        ("cursor", Some("default[]"), None, "expect_completed"),
        (
            "hermes",
            Some("openai-api:gpt-6-sol"),
            Some("low"),
            "expect_completed",
        ),
        (
            "omp",
            Some(omp_model_id.as_str()),
            Some("low"),
            "expect_completed",
        ),
        (
            "codex",
            Some("gpt-6.1-sol"),
            Some("low"),
            "expect_completed",
        ),
        (
            "pi",
            Some("anthropic/claude-haiku-4-5"),
            Some("off"),
            "expect_completed",
        ),
        (
            "opencode",
            Some("opencode/glm-5.3-flash-free"),
            Some("low"),
            "expect_completed",
        ),
        (
            "kimi_code",
            Some("kimi-code/k3.1-pro"),
            Some("high"),
            "expect_completed_or_actionable_error",
        ),
        (
            "claude_code",
            Some("sonnet"),
            Some("low"),
            "expect_actionable_error",
        ),
        ("muse_code", None, None, "expect_create_sign_in"),
        ("grok_build", None, None, "expect_create_sign_in"),
    ];

    for (harness_id, model_id, effort, expectation) in roster {
        let create_res = client.stream_call(
            "harness_session_create",
            json!({
                "thread_id": "thread-1",
                "harness_id": harness_id,
                "model_id": model_id,
            }),
        );
        if *expectation == "expect_create_sign_in" {
            let (code, msg) = extract_op_err(create_res.expect_err("expected sign-in error"));
            println!("[LIVE DAEMON] {harness_id} create -> code={code} msg={msg}");
            assert_eq!(
                code, "needs_sign_in",
                "{harness_id} must surface needs_sign_in"
            );
            assert!(
                msg.contains("Sign in to"),
                "unexpected message for {harness_id}: {msg}"
            );
            continue;
        }
        let created = create_res
            .unwrap_or_else(|e| panic!("{harness_id} harness_session_create failed: {e:?}"));
        let conv_id = created["binding"]["sessionId"]
            .as_str()
            .expect("sessionId")
            .to_owned();

        client
            .stream_call(
                "harness_session_send",
                json!({
                    "conversation_id": conv_id,
                    "text": "Reply with the single word PONG only.",
                    "effort": effort,
                    "request_id": uuid::Uuid::new_v4().to_string(),
                }),
            )
            .unwrap_or_else(|e| panic!("{harness_id} harness_session_send failed: {e:?}"));

        let snap = wait_for_turn_settled(client, &conv_id, 45);
        let turn = snap["turns"].as_array().unwrap().last().unwrap();
        let term_state = turn["terminalState"].as_str().unwrap_or("");
        let items = snap["items"].as_array().unwrap();
        let assistant_texts: Vec<&str> = items
            .iter()
            .filter(|i| i["kind"] == "assistant_message")
            .filter_map(|i| i["textContent"].as_str())
            .collect();
        let error_items: Vec<(&str, bool)> = items
            .iter()
            .filter(|i| i["kind"] == "error")
            .map(|i| {
                (
                    i["textContent"].as_str().unwrap_or(""),
                    !i["turnId"].is_null(),
                )
            })
            .collect();
        println!(
            "[LIVE DAEMON] {harness_id} -> terminalState={term_state} assistant={assistant_texts:?} errors={error_items:?}"
        );

        match *expectation {
            "expect_completed" => {
                assert_eq!(
                    term_state, "completed",
                    "{harness_id} turn must complete: {snap}"
                );
                let joined = assistant_texts.join(" ");
                assert!(
                    joined.to_uppercase().contains("PONG"),
                    "{harness_id} reply must contain PONG, got {joined:?}"
                );
                assert!(
                    !joined.contains("WritableIterable is closed"),
                    "{harness_id} must not leak stream teardown error: {joined:?}"
                );
            }
            "expect_completed_or_actionable_error" => {
                if term_state == "completed" {
                    assert!(!assistant_texts.join("").is_empty());
                } else {
                    assert_eq!(term_state, "failed");
                    assert!(
                        !error_items.is_empty(),
                        "{harness_id} must record durable error item"
                    );
                    let (err_msg, has_turn_id) = error_items[0];
                    assert!(has_turn_id, "{harness_id} error item must link turnId");
                    assert!(
                        !err_msg.is_empty() && err_msg != "This coding task could not finish.",
                        "{harness_id} must preserve real vendor error, got {err_msg:?}"
                    );
                }
            }
            "expect_actionable_error" => {
                assert_eq!(term_state, "failed", "{harness_id} expected failed turn");
                assert!(
                    !error_items.is_empty(),
                    "{harness_id} must record durable error item"
                );
                let (err_msg, has_turn_id) = error_items[0];
                assert!(has_turn_id, "{harness_id} error item must link turnId");
                assert!(
                    !err_msg.is_empty() && err_msg != "This coding task could not finish.",
                    "{harness_id} must preserve real vendor error, got {err_msg:?}"
                );
            }
            _ => unreachable!(),
        }
    }
}

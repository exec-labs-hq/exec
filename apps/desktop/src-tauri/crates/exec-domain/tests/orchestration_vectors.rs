//! Runs the language-neutral conformance vectors in
//! `docs/contracts/orchestration-vectors/` against the Rust implementation, so a
//! second implementation (the cloud ledger) can be held to the same cases.

use std::collections::BTreeMap;

use exec_domain::orchestration::address::AgentPath;
use exec_domain::orchestration::authority::{authorize, Request, Sender};
use exec_domain::orchestration::dispatcher::{
    next, Capacity, Decision, Dependency, DependencyInput, DependencyState, QueuedRow, Snapshot,
};
use exec_domain::orchestration::message::MessageKind;
use exec_domain::orchestration::types::SwarmIsolation;
use serde_json::{json, Value};

mod vectors;
use vectors::{cases, text};

fn path(value: &str) -> AgentPath {
    AgentPath::parse(value).unwrap()
}

#[test]
fn authority_vectors() {
    for case in cases("authority.json") {
        let name = text(&case, "name");
        let sender_path;
        let sender = match text(&case, "sender") {
            "user" => Sender::User,
            "system" => Sender::System,
            agent => {
                sender_path = path(agent);
                Sender::Agent(&sender_path)
            }
        };
        let recipient = path(text(&case, "recipient"));
        let request = Request {
            sender,
            recipient: &recipient,
            kind: MessageKind::parse(text(&case, "kind")).unwrap(),
            interrupt: case["interrupt"].as_bool().unwrap_or(false),
            answers_permission_prompt: case["answersPermissionPrompt"].as_bool().unwrap_or(false),
        };
        let actual = match authorize(&request) {
            Ok(verdict) => json!({
                "relation": verdict.relation.as_str(),
                "authority": verdict.authority.as_str(),
            }),
            Err(refusal) => json!({ "refusal": refusal.code() }),
        };
        assert_eq!(actual, case["expect"], "{name}");
    }
}

#[test]
fn address_vectors() {
    for case in cases("address.json") {
        if let Some(value) = case["text"].as_str() {
            let parsed = AgentPath::parse(value);
            assert_eq!(parsed.is_ok(), case["valid"] == true, "{value:?}");
            match parsed {
                Ok(parsed) => assert_eq!(json!(parsed.depth()), case["depth"], "{value:?}"),
                Err(error) => assert_eq!(error.code(), text(&case, "error"), "{value:?}"),
            }
        } else if case["parent"].is_string() {
            assert_eq!(
                path(text(&case, "of")).parent(),
                Some(path(text(&case, "parent")))
            );
        } else {
            let pair = &case["relation"];
            let relation = path(text(pair, "sender")).relation_to(&path(text(pair, "recipient")));
            assert_eq!(
                json!(relation.map(|r| r.as_str())),
                case["expect"],
                "{pair}"
            );
        }
    }
}

fn number(value: &Value, key: &str, default: i64) -> i64 {
    value[key].as_i64().unwrap_or(default)
}

fn flag(value: &Value, key: &str, default: bool) -> bool {
    value[key].as_bool().unwrap_or(default)
}

fn string_map<T>(value: &Value, key: &str, read: impl Fn(&Value) -> T) -> BTreeMap<String, T> {
    value[key]
        .as_object()
        .map(|map| map.iter().map(|(k, v)| (k.clone(), read(v))).collect())
        .unwrap_or_default()
}

fn dependency(value: &Value) -> Dependency {
    let path = text(value, "path").to_string();
    let state = match text(value, "state") {
        "pending" => DependencyState::Pending,
        "failed" => DependencyState::Failed,
        _ => DependencyState::Completed(DependencyInput {
            path: path.clone(),
            result_text: text(value, "resultText").to_string(),
            report: None,
            worktree_path: None,
            result_commit_sha: None,
            artifacts: vec![],
        }),
    };
    Dependency { path, state }
}

fn row(value: &Value) -> QueuedRow {
    let parent = text(value, "parentPath");
    let queue_id = text(value, "queueId");
    QueuedRow {
        queue_id: queue_id.into(),
        path: format!("{parent}/{queue_id}"),
        parent_path: parent.into(),
        enqueued_at_ms: number(value, "enqueuedAtMs", 0),
        deadline_at_ms: number(value, "deadlineAtMs", 1001),
        isolation: SwarmIsolation::parse(value["isolation"].as_str().unwrap_or("shared")).unwrap(),
        mutating: flag(value, "mutating", false),
        coordinator: flag(value, "coordinator", false),
        wake: flag(value, "wake", false),
        harness: value["harness"].as_str().unwrap_or("codex").into(),
        needs_session: flag(value, "needsSession", false),
        caller_worktree_depth: number(value, "callerWorktreeDepth", 0),
        caller_worktree_key: value["callerWorktreeKey"]
            .as_str()
            .unwrap_or("thread_1")
            .into(),
        dependencies: value["dependencies"]
            .as_array()
            .map(|all| all.iter().map(dependency).collect())
            .unwrap_or_default(),
    }
}

fn describe(decision: &Decision) -> Value {
    match decision {
        Decision::Start {
            queue_id,
            worktree_key,
            dependency_inputs,
            ..
        } => {
            let mut start = json!({ "start": queue_id, "worktreeKey": worktree_key });
            if !dependency_inputs.is_empty() {
                start["inputChars"] = dependency_inputs
                    .iter()
                    .map(|i| i.result_text.len())
                    .collect();
            }
            start
        }
        Decision::Block {
            queue_id,
            waiting_on,
            reason,
        } => {
            json!({ "block": queue_id, "reason": reason.code(), "waitingOn": waiting_on })
        }
        Decision::Fail { queue_id, code } => json!({ "fail": queue_id, "code": code.code() }),
    }
}

#[test]
fn dispatcher_vectors() {
    for case in cases("dispatcher.json") {
        let (input, limits) = (&case["snapshot"], &case["capacity"]);
        let snapshot = Snapshot {
            rows: input["rows"].as_array().unwrap().iter().map(row).collect(),
            lease_holders: string_map(input, "leaseHolders", |v| v.as_str().unwrap().to_string()),
            active_children_by_parent: string_map(input, "activeChildrenByParent", |v| {
                v.as_u64().unwrap() as u32
            }),
            window_by_parent: string_map(input, "windowByParent", |v| v.as_u64().unwrap() as u32),
            active_rsi_by_parent: BTreeMap::new(),
            rsi_swarm_enabled: flag(input, "rsiSwarmEnabled", true),
            now_ms: number(input, "nowMs", 1000),
        };
        let capacity = Capacity {
            global_free: number(limits, "globalFree", 16) as u32,
            session_free: number(limits, "sessionFree", 32) as u32,
            waiting_free: number(limits, "waitingFree", 64) as u32,
            per_parent_window: number(limits, "perParentWindow", 8) as u32,
            max_rsi_worktrees_per_parent: number(limits, "maxRsiWorktreesPerParent", 4) as u32,
            provider_free: string_map(limits, "providerFree", |v| v.as_u64().unwrap() as u32),
            max_worktree_depth: number(limits, "maxWorktreeDepth", 1),
        };
        let actual: Vec<Value> = next(&snapshot, &capacity).iter().map(describe).collect();
        assert_eq!(
            Value::Array(actual),
            case["expect"],
            "{}",
            text(&case, "name")
        );
    }
}

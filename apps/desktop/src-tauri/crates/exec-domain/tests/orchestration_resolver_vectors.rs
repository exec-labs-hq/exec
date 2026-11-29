//! Runs the role resolver conformance vectors in
//! `docs/contracts/orchestration-vectors/role_resolver.json` against the Rust implementation.

use exec_domain::orchestration::builtins::built_in_roles;
use exec_domain::orchestration::role_resolver::{
    resolve_worker_spec, AgentView, CallerFacts, EligibilityView, ResolveInput, RoleDirectory,
    RoleError, RolePolicy,
};
use exec_domain::orchestration::types::SwarmIsolation;
use exec_domain::store::orchestration::{InterfaceMode, MutationCapability};
use serde_json::{json, Value};

mod vectors;
use vectors::{cases, text};

fn flag_or(value: &Value, key: &str, default: bool) -> bool {
    value[key].as_bool().unwrap_or(default)
}

fn agent(
    id: &str,
    mode: InterfaceMode,
    has_tools: bool,
    not_ready: Option<&'static str>,
) -> AgentView {
    AgentView {
        id: id.into(),
        mode,
        has_tools,
        not_ready,
        models: vec![],
    }
}

fn parse_reason(reason: Option<&str>) -> Option<&'static str> {
    match reason {
        None => None,
        Some("not_signed_in") => Some("not_signed_in"),
        Some("disabled") => Some("disabled"),
        Some("not_installed") => Some("not_installed"),
        Some(other) => panic!("unsupported vector agent notReady reason: {other}"),
    }
}

fn case_eligibility(case: &Value, default: &EligibilityView) -> EligibilityView {
    let Some(entries) = case.get("agents").and_then(Value::as_array) else {
        return default.clone();
    };
    let agents = entries
        .iter()
        .map(|entry| {
            let mode = match entry["mode"].as_str().unwrap_or("managed") {
                "terminal" => InterfaceMode::Terminal,
                _ => InterfaceMode::Managed,
            };
            agent(
                text(entry, "id"),
                mode,
                flag_or(entry, "hasTools", mode == InterfaceMode::Managed),
                parse_reason(entry["notReady"].as_str()),
            )
        })
        .collect();
    EligibilityView { agents }
}

/// The refusal as the vector writes it: the code, plus the facts the refusal carries.
fn refusal_json(error: RoleError) -> Value {
    let refusal = error.into_refusal();
    let mut out = json!({ "code": refusal.code });
    for key in ["field", "valid", "agent", "reason"] {
        if let Some(value) = refusal.details.get(key) {
            out[key] = value.clone();
        }
    }
    out
}

#[test]
fn role_resolver_vectors() {
    // Default machine inventory omits antigravity_cli and pi so built-in roles exercise
    // fallback across ready candidates unless a vector overrides `agents`.
    let agents = vec![
        agent("codex", InterfaceMode::Managed, true, None),
        agent("opencode", InterfaceMode::Managed, true, None),
        agent(
            "claude_code",
            InterfaceMode::Managed,
            true,
            Some("not_signed_in"),
        ),
        agent("droid", InterfaceMode::Terminal, false, None),
    ];
    let default_eligibility = EligibilityView { agents };
    let directory = RoleDirectory {
        builtin: built_in_roles(),
        ..RoleDirectory::default()
    };
    for case in cases("role_resolver.json") {
        let name = text(&case, "name");
        let (caller, policy, item) = (&case["caller"], &case["policy"], &case["item"]);
        let caller = CallerFacts {
            depth: caller["depth"].as_i64().unwrap_or(0),
            worktree_depth: caller["worktreeDepth"].as_i64().unwrap_or(0),
            can_delegate: flag_or(caller, "canDelegate", true),
            mutation: MutationCapability::parse(caller["mutation"].as_str().unwrap_or("mutating")),
        };
        let policy = RolePolicy {
            delegation_enabled: flag_or(policy, "delegationEnabled", true),
            rsi_swarm_enabled: flag_or(policy, "rsiSwarmEnabled", true),
            max_depth: 4,
            max_worktree_depth: 1,
        };
        let eligibility = case_eligibility(&case, &default_eligibility);
        let spec = item.get("spec");
        let result = resolve_worker_spec(&ResolveInput {
            item_name: "vector",
            role: item["role"].as_str(),
            spec,
            agent: item["agent"].as_str(),
            isolation: SwarmIsolation::parse(item["isolation"].as_str().unwrap_or("shared"))
                .unwrap(),
            base_commit_sha: item["baseCommitSha"].as_str(),
            caller: &caller,
            policy: &policy,
            directory: &directory,
            eligibility: &eligibility,
        });
        let expect = &case["expect"];
        match result {
            Err(error) => {
                let actual = refusal_json(error);
                for (key, wanted) in expect.as_object().unwrap() {
                    assert_eq!(&actual[key], wanted, "{name}: {key} in {actual}");
                }
            }
            Ok(resolved) => {
                assert!(
                    expect.get("code").is_none(),
                    "{name}: resolved but expected {expect}"
                );
                let snapshot = &resolved.snapshot;
                let actual = json!({
                    "source": snapshot.source.as_str(),
                    "slug": snapshot.slug,
                    "mutation": snapshot.mutation.as_str(),
                    "isolation": snapshot.isolation.as_str(),
                    "canDelegate": snapshot.can_delegate,
                    "baseCommitSha": snapshot.base_commit_sha,
                    "agents": snapshot.candidates.iter().map(|c| c.agent.clone()).collect::<Vec<_>>(),
                });
                for (key, wanted) in expect.as_object().unwrap() {
                    assert_eq!(&actual[key], wanted, "{name}: {key}");
                }
            }
        }
    }
}

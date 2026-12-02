//! Roles and delegations the terminal-worker engine tests share.
use exec_domain::cloud_api::orchestration::{Role, RoleCandidate};
use exec_domain::orchestration::service::DelegateRequest;

use super::tests::{item, Harness};

pub(super) fn custom_role(slug: &str, instructions: &str, candidates: Vec<RoleCandidate>) -> Role {
    Role {
        id: format!("role-{slug}"),
        built_in: false,
        slug: slug.into(),
        name: slug.into(),
        summary: "summary".into(),
        instructions: instructions.into(),
        mutation_capability: "read_only".into(),
        planner_capability: false,
        can_delegate: false,
        skill_id: None,
        candidates,
        route_customized: false,
        route_degraded: false,
    }
}

pub(super) fn cand(position: i64, mode: &str, harness_id: &str) -> RoleCandidate {
    RoleCandidate {
        position,
        interface_mode: mode.into(),
        harness_id: harness_id.into(),
        model_id: None,
        model_effort: None,
    }
}

pub(super) fn delegate_role(
    h: &Harness,
    conv: &str,
    name: &str,
    role: &str,
    task: &str,
    now: i64,
) -> String {
    let mut it = item(name, task);
    it.role = Some(role.into());
    h.service
        .delegate(
            conv,
            &DelegateRequest {
                items: vec![it],
                window: None,
            },
            now,
        )
        .unwrap()
        .receipts[0]
        .worker_id
        .clone()
}

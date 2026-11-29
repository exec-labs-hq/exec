//! A delegating caller, a role directory, and agent readiness for the resolver tests.

use serde_json::{json, Value};

use super::builtins::built_in_roles;
use super::role_resolver::{
    resolve_worker_spec, AgentView, CallerFacts, EligibilityView, ModelView, ResolveInput,
    Resolved, RoleDirectory, RoleError, RolePolicy,
};
use super::types::SwarmIsolation;
use crate::store::orchestration::{InterfaceMode, MutationCapability};

pub(super) const SHA: &str = "a1b2c3d4e5f60718";

pub(super) struct Case {
    pub(super) role: Option<&'static str>,
    pub(super) spec: Option<Value>,
    pub(super) agent: Option<&'static str>,
    pub(super) isolation: SwarmIsolation,
    pub(super) sha: Option<String>,
    pub(super) caller: CallerFacts,
    pub(super) policy: RolePolicy,
    pub(super) directory: RoleDirectory,
    pub(super) view: EligibilityView,
}

pub(super) fn agent(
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

pub(super) fn case() -> Case {
    let mut codex = agent("codex", InterfaceMode::Managed, true, None);
    codex.models = vec![ModelView {
        id: "gpt-5".into(),
        efforts: vec!["low".into(), "high".into()],
    }];
    Case {
        role: None,
        spec: Some(json!({ "instructions": "Optimize the parser.", "agent": "codex" })),
        agent: None,
        isolation: SwarmIsolation::Shared,
        sha: None,
        caller: CallerFacts {
            depth: 0,
            worktree_depth: 0,
            can_delegate: true,
            mutation: MutationCapability::Mutating,
        },
        policy: RolePolicy {
            delegation_enabled: true,
            rsi_swarm_enabled: true,
            max_depth: 4,
            max_worktree_depth: 1,
        },
        directory: RoleDirectory {
            builtin: built_in_roles(),
            ..RoleDirectory::default()
        },
        view: EligibilityView {
            agents: vec![
                codex,
                agent("antigravity_cli", InterfaceMode::Managed, true, None),
                agent("opencode", InterfaceMode::Managed, true, None),
                agent(
                    "claude_code",
                    InterfaceMode::Managed,
                    true,
                    Some("not_signed_in"),
                ),
                agent("droid", InterfaceMode::Terminal, false, None),
            ],
        },
    }
}

impl Case {
    pub(super) fn run(&self) -> Result<Resolved, RoleError> {
        resolve_worker_spec(&ResolveInput {
            item_name: "opt_simd",
            role: self.role,
            spec: self.spec.as_ref(),
            agent: self.agent,
            isolation: self.isolation,
            base_commit_sha: self.sha.as_deref(),
            caller: &self.caller,
            policy: &self.policy,
            directory: &self.directory,
            eligibility: &self.view,
        })
    }

    pub(super) fn spec(mut self, patch: Value) -> Self {
        let spec = self.spec.as_mut().unwrap();
        for (key, value) in patch.as_object().unwrap() {
            spec[key] = value.clone();
        }
        self
    }

    pub(super) fn code(&self) -> &'static str {
        self.run().unwrap_err().code()
    }
}

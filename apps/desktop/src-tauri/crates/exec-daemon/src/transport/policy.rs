//! Server-assigned admission policy for local, SSH, and remote test connections.
//!
//! A remote test connection is deny-by-default. Adding a dispatch arm does
//! not make it network-safe: its payload may name a local path, depend on a
//! native credential callback, or launch a process. The small allowlist below
//! contains only daemon-owned state reads that accept no caller filesystem or
//! native secret authority.

use exec_domain::reliability::ServiceError;

mod ssh;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ConnectionClass {
    LocalNative,
    SshRunner,
    #[cfg(any(feature = "remote-test-harness", test))]
    RemoteTest,
}

impl ConnectionClass {
    pub(crate) fn accepts_native_control(self) -> bool {
        self == Self::LocalNative
    }

    pub(crate) fn binds_account_session(self) -> bool {
        matches!(self, Self::LocalNative | Self::SshRunner)
    }

    pub(crate) fn unary_refusal(self, name: &str) -> Option<ServiceError> {
        let admitted = match self {
            Self::LocalNative => true,
            Self::SshRunner => ssh::UNARY.contains(&name),
            #[cfg(any(feature = "remote-test-harness", test))]
            Self::RemoteTest => allows_remote_unary(name),
        };
        (!admitted).then(|| self.refusal("unary"))
    }

    pub(crate) fn refuse_unary(
        self,
        name: &str,
        payload: &serde_json::Value,
    ) -> Option<ServiceError> {
        if let Some(error) = self.unary_refusal(name) {
            return Some(error);
        }
        if self == Self::SshRunner
            && matches!(name, "read_agent_instructions" | "save_agent_instructions")
            && payload
                .as_object()
                .and_then(|object| object.get("scope"))
                .is_some_and(|scope| !scope.is_null())
        {
            return Some(self.refusal("unary"));
        }
        None
    }

    pub(crate) fn stream_refusal(self, name: &str) -> Option<ServiceError> {
        let admitted = match self {
            Self::LocalNative => true,
            Self::SshRunner => ssh::STREAM.contains(&name),
            #[cfg(any(feature = "remote-test-harness", test))]
            Self::RemoteTest => false,
        };
        (!admitted).then(|| self.refusal("stream"))
    }

    fn refusal(self, lane: &'static str) -> ServiceError {
        if self == Self::SshRunner {
            tracing::warn!(target: "execd", lane, "request refused by SSH runner policy");
            exec_runtime_metrics::inc(
                exec_runtime_metrics::SSH_RPC_REFUSALS_TOTAL,
                &[("lane", lane)],
            );
        }
        local_only_error()
    }
}

/// The complete set of supported unary operations intentionally admitted by
/// the M9 test listener. Every other supported operation is local-only.
#[cfg(any(feature = "remote-test-harness", test))]
const REMOTE_SAFE_UNARY: &[&str] = &[
    "orchestration_builtin_roles",
    "orchestration_get_thread",
    "orchestration_list_active",
];

/// Core unary operations added for SSH hosts, Loop MCP grants, and remote tools
/// remain strictly `LocalOnly` on the M9 test TLS listener.
#[cfg(any(feature = "remote-test-harness", test))]
const EXPLICIT_LOCAL_ONLY_UNARY: &[&str] = &[
    "browse_host_dir",
    "loop_mcp_grant_list",
    "loop_mcp_grant_revoke",
    "loop_mcp_grant_upsert",
    "remote_tool_action",
    "remote_tool_state",
];

#[cfg(any(feature = "remote-test-harness", test))]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum RemoteOperationScope {
    TransportSafe,
    LocalOnly,
    Unserved,
}

#[cfg(any(feature = "remote-test-harness", test))]
pub(crate) fn scope_for_unary(name: &str) -> RemoteOperationScope {
    if REMOTE_SAFE_UNARY.contains(&name) {
        RemoteOperationScope::TransportSafe
    } else if EXPLICIT_LOCAL_ONLY_UNARY.contains(&name) || crate::dispatch::is_supported(name) {
        RemoteOperationScope::LocalOnly
    } else {
        RemoteOperationScope::Unserved
    }
}

#[cfg(any(feature = "remote-test-harness", test))]
pub(crate) fn allows_remote_unary(name: &str) -> bool {
    matches!(scope_for_unary(name), RemoteOperationScope::TransportSafe)
}

fn local_only_error() -> ServiceError {
    ServiceError::new(
        "local_only",
        "This operation is only available on this computer.",
        false,
    )
}

#[cfg(test)]
mod tests {
    use super::{
        scope_for_unary, ssh, ConnectionClass, RemoteOperationScope, EXPLICIT_LOCAL_ONLY_UNARY,
        REMOTE_SAFE_UNARY,
    };

    #[derive(serde::Deserialize)]
    struct Inventory {
        commands: Vec<Command>,
    }

    #[derive(serde::Deserialize)]
    struct Command {
        name: String,
        scope: String,
        lane: String,
    }

    #[test]
    fn remote_admission_is_an_explicit_allowlist_over_the_generated_inventory() {
        let inventory: Inventory = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../../../packages/core/src/exec-protocol/command-inventory.generated.json"
        )))
        .expect("generated command inventory is valid JSON");
        let unary = inventory
            .commands
            .iter()
            .filter(|command| command.scope == "core" && command.lane == "unary")
            .map(|command| command.name.as_str())
            .collect::<Vec<_>>();

        assert!(REMOTE_SAFE_UNARY.iter().all(|name| unary.contains(name)));
        assert!(unary.iter().all(|name| {
            matches!(
                scope_for_unary(name),
                RemoteOperationScope::TransportSafe
                    | RemoteOperationScope::LocalOnly
                    | RemoteOperationScope::Unserved
            )
        }));
        assert!(
            unary
                .iter()
                .filter(|name| crate::dispatch::is_supported(name))
                .all(|name| { !matches!(scope_for_unary(name), RemoteOperationScope::Unserved) }),
            "every served core unary operation must be deliberately safe or local-only"
        );
    }

    #[test]
    fn ssh_allowlists_match_the_served_inventory_and_are_deny_by_default() {
        let inventory: Inventory = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../../../packages/core/src/exec-protocol/command-inventory.generated.json"
        )))
        .expect("generated command inventory is valid JSON");
        let in_lane = |name: &str, lane: &str| {
            inventory.commands.iter().any(|command| {
                command.scope == "core" && command.lane == lane && command.name == name
            })
        };
        for name in ssh::UNARY {
            assert!(
                in_lane(name, "unary") && crate::dispatch::is_supported(name),
                "{name}"
            );
        }
        for name in ssh::STREAM {
            assert!(in_lane(name, "stream"), "{name}");
            assert!(
                crate::dispatch::pty::supports(name)
                    || crate::dispatch::harness_stream::supports(name),
                "{name}"
            );
        }
        let ssh = ConnectionClass::SshRunner;
        for name in [
            "browse_host_dir",
            "loop_save",
            "memory_create",
            "plan_board_list",
            "resolve_workspace_file_link",
            "remote_tool_action",
            "user_mcp_server_list",
        ] {
            assert!(ssh.unary_refusal(name).is_none(), "{name}");
        }
        for name in [
            "authorize_studio_mcp",
            "dictation_action",
            "dictation_view",
            "harness_set_api_key",
            "storage_backup_preferences",
            "voice_realtime_record",
        ] {
            assert!(ssh.unary_refusal(name).is_some(), "{name}");
        }
        assert!(ssh.stream_refusal("studio_canvas_harness_close").is_some());
        assert!(!ssh.accepts_native_control());
        assert!(ssh.binds_account_session());
        assert!(!ConnectionClass::RemoteTest.binds_account_session());
    }

    #[test]
    fn every_unary_operation_has_an_explicit_remote_scope() {
        for name in EXPLICIT_LOCAL_ONLY_UNARY {
            assert!(
                crate::dispatch::is_supported(name),
                "explicitly classified operation '{name}' must be served by dispatch"
            );
            assert_eq!(scope_for_unary(name), RemoteOperationScope::LocalOnly);
        }
        for name in REMOTE_SAFE_UNARY {
            assert!(crate::dispatch::is_supported(name));
            assert_eq!(scope_for_unary(name), RemoteOperationScope::TransportSafe);
        }
    }

    #[test]
    fn ssh_runner_allows_project_agent_instructions_and_refuses_studio_scopes() {
        let ssh = ConnectionClass::SshRunner;
        let local = ConnectionClass::LocalNative;
        let scoped = serde_json::json!({
            "thread_id": "thread-1",
            "scope": {"surface": "canvas", "slug": "landing"},
        });
        for op in ["read_agent_instructions", "save_agent_instructions"] {
            assert!(ssh
                .refuse_unary(op, &serde_json::json!({"thread_id": "thread-1"}))
                .is_none());
            assert!(ssh
                .refuse_unary(
                    op,
                    &serde_json::json!({"thread_id": "thread-1", "scope": null}),
                )
                .is_none());
            let refused = ssh
                .refuse_unary(op, &scoped)
                .expect("SSH runner refuses Studio-scoped instructions");
            assert_eq!(refused.code, "local_only");
            assert!(local.refuse_unary(op, &scoped).is_none());
        }
    }
}

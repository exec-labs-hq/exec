//! Launch profiles for delegated workers: how the opening prompt is delivered.

/// How a delegated worker receives its opening prompt.
pub const PROMPT_IN_COMMAND: &str = "in_command";
/// Prompt is delivered after the worker signals ready.
pub const PROMPT_AFTER_READY: &str = "after_ready";
/// Prompt delivery is delegated to the provider adapter.
pub const PROMPT_PROVIDER_CUSTOM: &str = "provider_custom";

/// Ready timeout for Codex-backed workers (30s in ms).
pub const CODEX_READY_TIMEOUT_MS: i64 = 30_000;
/// Ready timeout for generic terminal workers (60s in ms).
pub const TERMINAL_READY_TIMEOUT_MS: i64 = 60_000;

/// Launch profile describing how to start a delegated worker.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DelegatedLaunchProfile {
    pub agent_id: String,
    pub interface_modes: Vec<String>,
    pub prompt_delivery_kind: String,
    pub ready_timeout_ms: i64,
    pub native_subagent_policy: String,
}

/// Launch profile for Codex agents.
///
/// Codex may use provider-owned subagents for short-lived task splitting.
/// They are projected inside the parent conversation, while Exec workers use
/// their own durable worker conversations.
pub fn codex_launch_profile() -> DelegatedLaunchProfile {
    DelegatedLaunchProfile {
        agent_id: "codex".to_string(),
        interface_modes: vec!["managed".to_string()],
        prompt_delivery_kind: PROMPT_IN_COMMAND.to_string(),
        ready_timeout_ms: CODEX_READY_TIMEOUT_MS,
        native_subagent_policy: "supported".to_string(),
    }
}

/// Managed harness ids with a certified delegated-launch profile.
///
/// Certification means the adapter owns a deterministic prompt-delivery
/// protocol and a fake-runtime test; installation is still verified at
/// launch, where a missing binary is a precise pre-start failure with
/// automatic fallback, not a silent hang.
pub fn managed_launch_profile(harness_id: &str) -> Option<DelegatedLaunchProfile> {
    let prompt = PROMPT_IN_COMMAND.to_string();
    let profile = |agent_id: &str| DelegatedLaunchProfile {
        agent_id: agent_id.to_string(),
        interface_modes: vec!["managed".to_string()],
        prompt_delivery_kind: prompt.clone(),
        ready_timeout_ms: CODEX_READY_TIMEOUT_MS,
        native_subagent_policy: "supported".to_string(),
    };
    match harness_id {
        "codex" => Some(codex_launch_profile()),
        "pi" | "claude_code" | "opencode" | "copilot" | "kimi_code" | "grok_build"
        | "antigravity_cli" | "cursor" | "muse_code" | "hermes" | "omp" => {
            Some(profile(harness_id))
        }
        _ => None,
    }
}

/// Launch profile for generic terminal agents.
///
/// Terminal agents receive the prompt after they signal ready, with a
/// longer 60s ready timeout.
pub fn generic_terminal_profile(agent_id: &str) -> DelegatedLaunchProfile {
    DelegatedLaunchProfile {
        agent_id: agent_id.to_string(),
        interface_modes: vec!["terminal".to_string()],
        prompt_delivery_kind: PROMPT_AFTER_READY.to_string(),
        ready_timeout_ms: TERMINAL_READY_TIMEOUT_MS,
        native_subagent_policy: "supported".to_string(),
    }
}

/// Whether a natively spawned child counts as an Exec worker.
///
/// Always false: only Exec-supervised processes are workers. Native
/// subagents spawned by a provider CLI are outside Exec supervision
/// and must never be treated as delegated workers.
pub fn native_child_is_exec_worker() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_profile_allows_native_subagents() {
        let profile = codex_launch_profile();
        assert_eq!(profile.prompt_delivery_kind, PROMPT_IN_COMMAND);
        assert_eq!(profile.ready_timeout_ms, 30_000);
        assert_eq!(profile.native_subagent_policy, "supported");
    }

    #[test]
    fn terminal_profile_uses_after_ready_and_60s() {
        let profile = generic_terminal_profile("my-agent");
        assert_eq!(profile.agent_id, "my-agent");
        assert_eq!(profile.prompt_delivery_kind, PROMPT_AFTER_READY);
        assert_eq!(profile.ready_timeout_ms, 60_000);
    }

    #[test]
    fn managed_certification_is_explicit_per_adapter() {
        for certified in [
            "codex",
            "pi",
            "claude_code",
            "opencode",
            "copilot",
            "kimi_code",
            "grok_build",
            "antigravity_cli",
            "cursor",
            "muse_code",
            "hermes",
            "omp",
        ] {
            let profile = managed_launch_profile(certified);
            assert!(profile.is_some(), "{certified} must be certified");
            assert_eq!(
                profile.expect("certified").prompt_delivery_kind,
                PROMPT_IN_COMMAND
            );
        }
        assert!(managed_launch_profile("unknown_vendor").is_none());
        assert!(managed_launch_profile("antigravity").is_none());
    }

    #[test]
    fn native_child_is_never_exec_worker() {
        assert!(!native_child_is_exec_worker());
    }
}

use super::{
    antigravity, claude_code, codex, command_code, copilot, cursor, grok_build, opencode, pi,
    prime_agent, qwen_code, SessionSourceAdapter,
};

/// Every adapter compiled into this build.
///
/// OpenCode is included for its Managed identity and its join with Exec
/// conversations. Its sessions are read by the index from its SQLite database,
/// not by the transcript-file walk.
pub fn adapters() -> &'static [&'static dyn SessionSourceAdapter] {
    &[
        &codex::CodexSource,
        &claude_code::ClaudeCodeSource,
        &pi::PiSource,
        &prime_agent::PrimeAgentSource,
        &command_code::CommandCodeSource,
        &qwen_code::QwenCodeSource,
        &copilot::CopilotSource,
        &grok_build::GrokBuildSource,
        &cursor::CursorSource,
        &opencode::OpenCodeSource,
        &antigravity::AntigravitySource,
    ]
}

pub fn adapter(provider_id: &str) -> Option<&'static dyn SessionSourceAdapter> {
    adapters()
        .iter()
        .copied()
        .find(|adapter| adapter.provider_id() == provider_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_sessions::providers::ResumeContract;
    use crate::terminal_agents::{curated_agent, ResumeArg};

    /// A row is offered for resume once its curated agent is launchable, so that agent must
    /// also carry a resume recipe that takes the session id. Without one the row would list
    /// as resumable and then fail when the person clicked it.
    #[test]
    fn every_terminal_provider_has_a_resume_recipe_that_takes_the_session_id() {
        for adapter in adapters() {
            let ResumeContract::TerminalAgent { curated_agent_id } = adapter.resume() else {
                continue;
            };
            let agent = curated_agent(curated_agent_id)
                .unwrap_or_else(|| panic!("{curated_agent_id} is not a curated agent"));
            let recipe = agent
                .resume
                .unwrap_or_else(|| panic!("{curated_agent_id} has no resume recipe"));
            assert!(
                recipe
                    .args
                    .iter()
                    .any(|arg| matches!(arg, ResumeArg::SessionId)),
                "{curated_agent_id}'s recipe never passes the session id"
            );
        }
    }

    #[test]
    fn provider_ids_are_unique() {
        let mut ids: Vec<_> = adapters().iter().map(|a| a.provider_id()).collect();
        ids.sort_unstable();
        let total = ids.len();
        ids.dedup();
        assert_eq!(ids.len(), total, "two providers share an id");
    }
}

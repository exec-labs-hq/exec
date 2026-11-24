use super::*;

/// The product allowlist.
///
/// Commands were verified against vendor-owned documentation on 2026-11-13 and
/// must be re-verified before any release that changes this table. No descriptor
/// carries a flag that disables the vendor's own approvals, sandboxing, or hook
/// trust for interactive sessions: Exec launches these tools as their vendor
/// documents them.
pub static CURATED_TERMINAL_AGENTS: &[CuratedTerminalAgent] = &[
    CuratedTerminalAgent {
        id: "prime_agent",
        display_name: "Prime Agent",
        description: "Prime Intellect's coding CLI in its own terminal.",
        executable_key: "prime_agent",
        program_candidates: &["prime-agent"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://github.com/PrimeIntellect-ai/prime-agent",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 10,
        // No documented one-prompt mode is known, so it cannot write lessons.
        headless: None,
        // `prime-agent --help`: `-r, --resume [path|id]`. Verified on 2026-10-19: `prime-agent --resume <id>`
        // resumed a real session and remembered its first message.
        resume: Some(TerminalResumeProfile {
            args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
        }),
        prompt: None,
    },
    CuratedTerminalAgent {
        id: "droid",
        display_name: "Droid",
        description: "Factory's coding CLI in its own terminal.",
        executable_key: "droid",
        program_candidates: &["droid"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://docs.factory.ai/cli/getting-started/overview",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 20,
        // `droid exec <prompt>` runs one non-interactive prompt and exits.
        headless: Some(TerminalHeadlessProfile {
            args: &[PromptArg::Literal("exec"), PromptArg::Prompt],
        }),
        // `droid --resume <id>` reopens a prior session interactively.
        resume: Some(TerminalResumeProfile {
            args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
        }),
        // `droid "<prompt>"` starts an interactive session with an initial prompt.
        prompt: Some(TerminalPromptProfile {
            args: &[PromptArg::Prompt],
        }),
    },
    CuratedTerminalAgent {
        id: "mistral_vibe",
        display_name: "Mistral Vibe",
        description: "Mistral's coding CLI in its own terminal.",
        executable_key: "mistral_vibe",
        program_candidates: &["vibe", "mistral-vibe"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://docs.mistral.ai/",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 30,
        // `vibe -p <prompt>` runs one prompt non-interactively and exits.
        headless: Some(TerminalHeadlessProfile {
            args: &[PromptArg::Literal("-p"), PromptArg::Prompt],
        }),
        resume: None,
        prompt: None,
    },
];

/// The argv tokens that carry one initial prompt for this agent.
///
/// Refuses when the agent has no reviewed prompt form, and when the message
/// itself cannot be an argument. Both are refusals rather than silent drops:
/// the person pressed Send, and a prompt must either be delivered or reported.
pub fn prompt_args(
    descriptor: &'static CuratedTerminalAgent,
    prompt: &str,
) -> Result<Vec<String>, ServiceError> {
    let profile = descriptor
        .prompt
        .ok_or_else(|| agent_error(REASON_INVALID))?;
    interactive_prompt_args(profile, prompt)
}

pub(super) fn interactive_prompt_args(
    profile: TerminalPromptProfile,
    prompt: &str,
) -> Result<Vec<String>, ServiceError> {
    if !launch_prompt_is_deliverable(prompt) {
        return Err(agent_error(REASON_INVALID));
    }
    Ok(profile
        .args
        .iter()
        .map(|arg| match arg {
            PromptArg::Literal(value) => (*value).to_string(),
            PromptArg::Prompt => prompt.trim().to_string(),
        })
        .collect())
}

/// The argv for one one-shot run of this agent.
///
/// Refuses when the agent has no reviewed one-shot form, and when the prompt
/// cannot be an argument; neither is silently dropped.
pub fn headless_args(
    descriptor: &'static CuratedTerminalAgent,
    prompt: &str,
) -> Result<Vec<String>, ServiceError> {
    let profile = descriptor
        .headless
        .ok_or_else(|| agent_error(REASON_NO_HEADLESS))?;
    if !headless_prompt_is_deliverable(prompt) {
        return Err(agent_error(REASON_INVALID));
    }
    Ok(profile
        .args
        .iter()
        .map(|arg| match arg {
            PromptArg::Literal(value) => (*value).to_string(),
            PromptArg::Prompt => prompt.trim().to_string(),
        })
        .collect())
}

pub fn curated_agent(id: &str) -> Option<&'static CuratedTerminalAgent> {
    CURATED_TERMINAL_AGENTS
        .iter()
        .find(|descriptor| descriptor.id == id)
}

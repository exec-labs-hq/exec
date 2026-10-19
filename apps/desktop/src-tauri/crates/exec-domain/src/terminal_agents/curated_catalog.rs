use super::*;

/// The product allowlist.
///
/// Commands were verified against vendor-owned documentation on 2026-09-07 and
/// must be re-verified before any release that changes this table. No descriptor
/// carries a flag that disables the vendor's own approvals, sandboxing, or hook
/// trust: Exec launches these tools exactly as their vendor documents them.
///
/// The one reviewed exception is Cursor's one-shot form, which passes
/// `--trust` because it has no person to answer the workspace-trust prompt.
/// One-shot forms are only used by the lesson writer, which runs them in an
/// empty directory Exec created for that single run, so there is nothing in it
/// to trust.
pub static CURATED_TERMINAL_AGENTS: &[CuratedTerminalAgent] = &[
    CuratedTerminalAgent {
        id: "copilot",
        display_name: "Copilot",
        description: "GitHub Copilot CLI in its own terminal.",
        executable_key: "copilot",
        program_candidates: &["copilot"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url:
            "https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 30,
        // One prompt, one answer, then exit. `copilot -p <text>` runs one prompt non-interactively and exits; tools that need approval are denied.
        headless: Some(TerminalHeadlessProfile {
            args: &[PromptArg::Literal("-p"), PromptArg::Prompt],
        }),
        // `copilot --help`: `-r, --resume [<value>]`. Verified on 2026-10-19: `copilot --resume <id>` resumed
        // a real session and remembered its first message.
        resume: Some(TerminalResumeProfile {
            args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
        }),
        // Not installed on any machine this table has been checked from, so no
        // interactive prompt form is claimed for it.
        prompt: None,
    },
    CuratedTerminalAgent {
        id: "kimi_code",
        display_name: "Kimi Code",
        description: "Moonshot's coding CLI in its own terminal.",
        executable_key: "kimi_code",
        program_candidates: &["kimi"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://www.kimi.com/help/kimi-code/cli-getting-started",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 50,
        // One prompt, one answer, then exit. `kimi -p <prompt>` runs one prompt non-interactively and prints the response.
        headless: Some(TerminalHeadlessProfile {
            args: &[PromptArg::Literal("-p"), PromptArg::Prompt],
        }),
        resume: None,
        // `kimi --help`: `-p, --prompt <prompt>  Run one prompt
        // non-interactively and print the response`. That answers and exits,
        // so using it here would replace this agent's session with a command
        // that prints once. Kimi documents no interactive prompt form, so a
        // first message is typed into its interface.
        prompt: None,
    },
    CuratedTerminalAgent {
        id: "hermes",
        display_name: "Hermes",
        description: "Nous Research's coding CLI in its own terminal.",
        executable_key: "hermes",
        program_candidates: &["hermes"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://hermes-agent.nousresearch.com/docs/user-guide/cli",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 55,
        // One prompt, one answer, then exit. `hermes -z <prompt>` is the documented one-shot mode.
        headless: Some(TerminalHeadlessProfile {
            args: &[PromptArg::Literal("-z"), PromptArg::Prompt],
        }),
        resume: None,
        // `hermes --help` and `hermes chat --help`: `-z/--oneshot PROMPT` and
        // `-q/--query QUERY`, both documented as non-interactive single
        // queries. Same reason as Kimi: neither continues the session.
        prompt: None,
    },
    CuratedTerminalAgent {
        id: "qwen_code",
        display_name: "Qwen Code",
        description: "Alibaba's coding CLI in its own terminal.",
        executable_key: "qwen_code",
        program_candidates: &["qwen"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://github.com/QwenLM/qwen-code",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 60,
        // One prompt, one answer, then exit. `--approval-mode plan` analyzes only; the positional prompt runs non-interactively.
        headless: Some(TerminalHeadlessProfile {
            args: &[PromptArg::Literal("--approval-mode"), PromptArg::Literal("plan"), PromptArg::Prompt],
        }),
        // `qwen --help`: `-r, --resume  Resume a specific session by its ID`.
        resume: Some(TerminalResumeProfile {
            args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
        }),
        prompt: None,
    },
    CuratedTerminalAgent {
        id: "grok_build",
        display_name: "Grok Build",
        description: "xAI's coding CLI in its own terminal.",
        executable_key: "grok_build",
        program_candidates: &["grok"],
        launch_args: &[],
        // Documented as a bare subcommand, not a flag. This is exactly why the
        // probe predicate requires a version-shaped match and not just exit 0:
        // an unrelated binary would print help and succeed.
        probe_args: &["version"],
        installation_url: "https://docs.x.ai/build/cli/reference",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 70,
        // One prompt, one answer, then exit. `grok -p <prompt>` (`--single`) runs one prompt and exits.
        headless: Some(TerminalHeadlessProfile {
            args: &[PromptArg::Literal("-p"), PromptArg::Prompt],
        }),
        // `grok --help`: `-r, --resume [<SESSION_ID_OR_TITLE>]`. Verified on 2026-10-19: `grok --resume <id>`
        // resumed a real session and remembered its first message.
        resume: Some(TerminalResumeProfile {
            args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
        }),
        prompt: None,
    },
    CuratedTerminalAgent {
        id: "command_code",
        display_name: "Command Code",
        description: "Cohere's coding CLI in its own terminal.",
        executable_key: "command_code",
        // The vendor documents the full spelling as the cross-platform command.
        // `cmd` is deliberately not a candidate: it collides with the Windows
        // command interpreter.
        program_candidates: &["command-code"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://commandcode.ai/docs/quickstart",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 80,
        // One prompt, one answer, then exit. Mirrors the audited print invocation in the Command Code pack: plan mode, bounded turns.
        headless: Some(TerminalHeadlessProfile {
            args: &[PromptArg::Literal("--print"), PromptArg::Literal("--permission-mode"), PromptArg::Literal("plan"), PromptArg::Literal("--max-turns"), PromptArg::Literal("10"), PromptArg::Literal("--skip-onboarding"), PromptArg::Prompt],
        }),
        // `command-code --help`: `-r, --resume [name]  Resume a conversation by id or name`.
        resume: Some(TerminalResumeProfile {
            args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
        }),
        // `command-code --help`: `command-code "message"  Start with initial
        // message`. Positional, and it starts the interactive session.
        prompt: Some(TerminalPromptProfile {
            args: &[PromptArg::Prompt],
        }),
    },
    CuratedTerminalAgent {
        id: "antigravity",
        display_name: "Antigravity",
        description: "Google Antigravity CLI in its own terminal.",
        executable_key: "antigravity",
        program_candidates: &["agy", "antigravity"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://antigravity.google/docs/cli-getting-started",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 25,
        // One prompt, one answer, then exit. `agy -p <prompt>` is the documented one-shot print mode.
        headless: Some(TerminalHeadlessProfile {
            args: &[PromptArg::Literal("-p"), PromptArg::Prompt],
        }),
        resume: Some(TerminalResumeProfile {
            args: &[ResumeArg::Literal("--conversation"), ResumeArg::SessionId],
        }),
        // `agy --help`: `--prompt-interactive  Run an initial prompt
        // interactively and continue the session`. The long spelling is used
        // rather than `-i` so a future short-flag change cannot silently
        // retarget it - and deliberately not `--print`/`--prompt`, which are
        // the same vendor's non-interactive mode.
        prompt: Some(TerminalPromptProfile {
            args: &[
                PromptArg::Literal("--prompt-interactive"),
                PromptArg::Prompt,
            ],
        }),
    },
    CuratedTerminalAgent {
        id: "cursor",
        display_name: "Cursor",
        description: "Cursor CLI in its own terminal.",
        executable_key: "cursor",
        // `cursor` is the editor launcher - `cursor --help` answers with
        // `Usage: cursor [options][paths...]` and `--diff`, `--merge`,
        // `--goto`. Spawning it in a PTY opens an IDE window rather than an
        // agent, so the agent CLI is the only candidate. With it absent the
        // row reads "not installed" and offers the vendor's install page,
        // which is honest; launching the wrong program was not.
        program_candidates: &["cursor-agent"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://docs.cursor.com/en/cli/overview",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 35,
        // One prompt, one answer, then exit. `cursor-agent -p` prints and exits; `--trust` answers the workspace-trust prompt, which would otherwise wait for a person (see the note above).
        headless: Some(TerminalHeadlessProfile {
            args: &[PromptArg::Literal("-p"), PromptArg::Literal("--trust"), PromptArg::Prompt],
        }),
        // `cursor-agent --help`: `--resume [chatId]`. Not verified by a run: on 2026-10-19 Cursor's service
        // dropped the connection on most runs, fresh or resumed, so no resume could finish.
        resume: Some(TerminalResumeProfile {
            args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
        }),
        prompt: None,
    },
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
        order: 105,
        // No documented one-prompt mode is known, so it cannot write lessons.
        headless: None,
        // `prime-agent --help`: `-r, --resume [path|id]`. Verified on 2026-10-19: `prime-agent --resume <id>`
        // resumed a real session and remembered its first message.
        resume: Some(TerminalResumeProfile {
            args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
        }),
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

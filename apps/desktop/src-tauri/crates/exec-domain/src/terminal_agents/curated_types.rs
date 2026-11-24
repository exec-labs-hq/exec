// Curated catalog
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    MacOs,
    Linux,
    // Constructed only on a Windows build, where it is the value every
    // descriptor comparison fails against. Kept in the enum unconditionally so
    // the catalog's platform lists stay one shape on every target.
    #[allow(dead_code)]
    Windows,
}

pub fn current_platform() -> Platform {
    #[cfg(target_os = "macos")]
    {
        Platform::MacOs
    }
    #[cfg(target_os = "linux")]
    {
        Platform::Linux
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        Platform::Windows
    }
}

/// One token of a reviewed resume command line.
///
/// There are exactly three kinds, and none can come from the renderer. A
/// `Literal` is compiled in. `SessionId` is filled from a provider value after
/// it is checked not to be a flag. `SessionPath` is available only to an
/// internal managed-resume profile and is the revalidated, private source path
/// from the native session catalog. There is no free-form token.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResumeArg {
    Literal(&'static str),
    SessionId,
    SessionPath,
}

/// How one curated agent reopens a previous session of its own.
///
/// Verified against the vendor's own `--help` on 2026-09-07 and must be
/// re-verified before any release that changes this table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalResumeProfile {
    pub args: &'static [ResumeArg],
}

/// One token of a reviewed initial-prompt command line.
///
/// Two kinds, and only one of them carries anything from outside: `Prompt` is
/// the person's own message, checked by `launch_prompt_is_deliverable` before
/// it is placed. Everything else is compiled in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PromptArg {
    Literal(&'static str),
    Prompt,
}

/// How one curated agent is started with an initial prompt, keeping its
/// interactive session.
///
/// **Interactive is the whole requirement.** Most of these CLIs also have a
/// print or one-shot mode that answers and exits; using one of those here would
/// replace a Terminal agent with a command that prints and dies, which is not
/// the experience a person asked for. A profile belongs here only when the
/// vendor documents that the prompt *continues* into the session.
///
/// Verified against the vendor's own `--help` and must be re-verified before
/// any release that changes this table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalPromptProfile {
    pub args: &'static [PromptArg],
}

/// How one curated agent answers a single prompt and exits.
///
/// This is the opposite of `TerminalPromptProfile`: it is the vendor's
/// documented print or one-shot mode, used only where Exec needs one answer
/// from an agent with no person at the keyboard (the Memory lesson writer). The
/// agent is run with no input stream, so a profile must never rely on one.
///
/// Verified against the vendor's own `--help` and must be re-verified before
/// any release that changes this table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalHeadlessProfile {
    pub args: &'static [PromptArg],
}

/// The longest prompt a one-shot run may carry on its command line.
///
/// Under Linux's 128 KiB limit for a single argument, and above the largest
/// lesson story plus its instructions.
pub const MAX_HEADLESS_PROMPT_BYTES: usize = 100 * 1024;

/// Whether a prompt can be one command-line argument of a one-shot run.
/// The same leading-dash rule as `launch_prompt_is_deliverable` applies, for
/// the same reason.
pub fn headless_prompt_is_deliverable(prompt: &str) -> bool {
    let trimmed = prompt.trim();
    !trimmed.is_empty() && trimmed.len() <= MAX_HEADLESS_PROMPT_BYTES && !trimmed.starts_with('-')
}

/// The longest initial prompt that may be placed on a command line.
///
/// Well inside every platform's argument limit, and large enough for a plan
/// section plus a comment thread. A longer message is delivered by typing
/// instead, which has no such limit.
pub const MAX_LAUNCH_PROMPT_BYTES: usize = 16 * 1024;

/// Whether a message can be delivered as a command-line argument.
///
/// Two rules, and the second is the one that matters. A message beginning with
/// `-` is an option to every argument parser ever written, so placing one as a
/// positional prompt would either fail the launch or, worse, set a flag the
/// person never asked for. Such a message is typed instead.
///
/// This rule is mirrored in `ui/features/terminal`, so the renderer
/// chooses the same delivery this boundary would accept. Native enforces it
/// regardless: a renderer bug must not reach an argument vector.
pub fn launch_prompt_is_deliverable(prompt: &str) -> bool {
    let trimmed = prompt.trim();
    !trimmed.is_empty() && trimmed.len() <= MAX_LAUNCH_PROMPT_BYTES && !trimmed.starts_with('-')
}

/// A provider whose sessions normally open as Managed conversations, but whose
/// prior sessions reopen in their own terminal UI. These profiles are separate
/// from the Terminal-agent catalog so the workspace creation menu does not
/// offer duplicate agent choices.
pub struct ManagedSessionResumeProfile {
    pub provider_id: &'static str,
    pub display_name: &'static str,
    pub executable_key: &'static str,
    pub program_candidates: &'static [&'static str],
    pub args: &'static [ResumeArg],
}

const MANAGED_SESSION_RESUME_PROFILES: &[ManagedSessionResumeProfile] = &[
    ManagedSessionResumeProfile {
        provider_id: "claude_code",
        display_name: "Claude Code",
        executable_key: "claude_code",
        program_candidates: &["claude"],
        args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
    },
    ManagedSessionResumeProfile {
        provider_id: "codex",
        display_name: "Codex",
        executable_key: "codex",
        program_candidates: &["codex"],
        args: &[ResumeArg::Literal("resume"), ResumeArg::SessionId],
    },
    ManagedSessionResumeProfile {
        provider_id: "pi",
        display_name: "Pi",
        executable_key: "pi",
        program_candidates: &["pi"],
        args: &[ResumeArg::Literal("--session"), ResumeArg::SessionPath],
    },
    ManagedSessionResumeProfile {
        provider_id: "opencode",
        display_name: "OpenCode",
        executable_key: "opencode",
        program_candidates: &["opencode"],
        args: &[ResumeArg::Literal("--session"), ResumeArg::SessionId],
    },
    ManagedSessionResumeProfile {
        provider_id: "copilot",
        display_name: "Copilot",
        executable_key: "copilot",
        program_candidates: &["copilot"],
        args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
    },
    ManagedSessionResumeProfile {
        provider_id: "kimi_code",
        display_name: "Kimi Code",
        executable_key: "kimi_code",
        program_candidates: &["kimi"],
        args: &[ResumeArg::Literal("--session"), ResumeArg::SessionId],
    },
    ManagedSessionResumeProfile {
        provider_id: "grok_build",
        display_name: "Grok Build",
        executable_key: "grok_build",
        program_candidates: &["grok"],
        args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
    },
    ManagedSessionResumeProfile {
        provider_id: "antigravity",
        display_name: "Antigravity",
        executable_key: "antigravity_cli",
        program_candidates: &["agy", "antigravity"],
        args: &[ResumeArg::Literal("--conversation"), ResumeArg::SessionId],
    },
    ManagedSessionResumeProfile {
        provider_id: "antigravity_cli",
        display_name: "Antigravity",
        executable_key: "antigravity_cli",
        program_candidates: &["agy", "antigravity"],
        args: &[ResumeArg::Literal("--conversation"), ResumeArg::SessionId],
    },
    ManagedSessionResumeProfile {
        provider_id: "cursor",
        display_name: "Cursor",
        executable_key: "cursor",
        program_candidates: &["cursor-agent"],
        args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
    },
    ManagedSessionResumeProfile {
        provider_id: "muse_code",
        display_name: "Muse Code",
        executable_key: "muse_code",
        program_candidates: &["muse"],
        args: &[ResumeArg::Literal("resume"), ResumeArg::SessionId],
    },
    ManagedSessionResumeProfile {
        provider_id: "hermes",
        display_name: "Hermes",
        executable_key: "hermes",
        program_candidates: &["hermes"],
        args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
    },
    ManagedSessionResumeProfile {
        provider_id: "omp",
        display_name: "OMP",
        executable_key: "omp",
        program_candidates: &["omp"],
        args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
    },
];

/// Every provider with a terminal invocation, in the order the terminal view lists them.
pub fn managed_session_resume_profiles() -> &'static [ManagedSessionResumeProfile] {
    MANAGED_SESSION_RESUME_PROFILES
}

pub fn managed_session_resume_profile(
    provider_id: &str,
) -> Option<&'static ManagedSessionResumeProfile> {
    MANAGED_SESSION_RESUME_PROFILES
        .iter()
        .find(|profile| profile.provider_id == provider_id)
}

/// One reviewed vendor CLI.
///
/// Every field is compiled in. There is no downloaded manifest and no renderer
/// object behind any of this, so a curated agent's launch argv cannot be edited
/// by anything short of a code review and a release.
pub struct CuratedTerminalAgent {
    /// Local id. The routed id is `terminal:curated:<id>`.
    pub id: &'static str,
    pub display_name: &'static str,
    pub description: &'static str,
    /// Key into the shared executable-override table.
    ///
    /// For an agent that used to ship as a chat harness this is that harness's
    /// id, so a path the person chose before this release still applies. One
    /// binary, one recorded location, regardless of which experience uses it.
    pub executable_key: &'static str,
    /// Program names to look for, in vendor-preference order.
    pub program_candidates: &'static [&'static str],
    /// Literal argv for an interactive session. Empty means "bare command".
    pub launch_args: &'static [&'static str],
    /// Literal argv for the non-interactive version probe.
    pub probe_args: &'static [&'static str],
    pub installation_url: &'static str,
    pub platforms: &'static [Platform],
    /// Display order within the Terminal agents group.
    pub order: u16,
    /// Literal argv for reopening a previous session, when this vendor
    /// documents one. `None` means sessions of this agent are listed but not
    /// resumed, which is an honest state rather than a broken button.
    pub resume: Option<TerminalResumeProfile>,
    /// How this vendor takes an initial prompt while staying interactive, when
    /// it takes one at all. `None` means a first message to this agent is typed
    /// into its interface instead.
    pub prompt: Option<TerminalPromptProfile>,
    /// How this vendor answers one prompt and exits, when it documents that.
    /// `None` means the agent cannot be used where no person is present.
    pub headless: Option<TerminalHeadlessProfile>,
}

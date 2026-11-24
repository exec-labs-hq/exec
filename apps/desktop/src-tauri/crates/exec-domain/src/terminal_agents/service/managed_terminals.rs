use super::super::*;
use super::TerminalAgentService;

const MANAGED_TERMINAL_PLATFORMS: [Platform; 2] = [Platform::MacOs, Platform::Linux];

fn canonical_managed_terminal_provider(provider_id: &str) -> &str {
    match provider_id {
        // Existing tabs can still have the shorter launch ID.
        "antigravity" => "antigravity_cli",
        other => other,
    }
}

fn managed_prompt_profile(provider_id: &str) -> Option<TerminalPromptProfile> {
    let args: &'static [PromptArg] = match provider_id {
        // https://learn.chatgpt.com/docs/developer-commands?surface=cli#codex
        "codex" => &[PromptArg::Literal("--"), PromptArg::Prompt],
        // https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference
        "copilot" => &[PromptArg::Literal("-i"), PromptArg::Prompt],
        // https://antigravity.google/docs/cli/reference/#command-line-flags
        "antigravity_cli" => &[
            PromptArg::Literal("--prompt-interactive"),
            PromptArg::Prompt,
        ],
        _ => return None,
    };
    Some(TerminalPromptProfile { args })
}

pub(super) fn managed_prompt_args(
    provider_id: &str,
    prompt: &str,
) -> Result<Vec<String>, ServiceError> {
    let trimmed = prompt.trim();
    // Keep control-form text out of vendor interactive prompt parsers.
    if trimmed.starts_with(['!', '/']) || trimmed.contains('\0') {
        return Err(agent_error(REASON_INVALID));
    }
    let profile = managed_prompt_profile(provider_id).ok_or_else(|| agent_error(REASON_INVALID))?;
    super::super::curated_catalog::interactive_prompt_args(profile, trimmed)
}

impl TerminalAgentService {
    /// The terminal view of each Managed chat agent whose CLI is installed here.
    ///
    /// Tier 1 only, like the curated catalog: it stats files and never spawns a process. A
    /// provider that is not installed is reported as such rather than dropped, so the renderer
    /// decides what to show. Aliases of one executable (the two Antigravity ids) appear once.
    pub(super) fn managed_terminal_items(
        &self,
        overrides: &HashMap<String, String>,
        platform: Platform,
    ) -> Vec<AgentCatalogItem> {
        let supported = MANAGED_TERMINAL_PLATFORMS.contains(&platform);
        managed_session_resume_profiles()
            .iter()
            .filter(|profile| {
                profile.provider_id == canonical_managed_terminal_provider(profile.provider_id)
            })
            .zip(0u16..)
            .map(|(profile, index)| {
                let program = supported
                    .then(|| {
                        self.discover_program(
                            profile.executable_key,
                            profile.program_candidates,
                            overrides,
                        )
                    })
                    .flatten();
                let (readiness, reason) = if !supported {
                    (
                        AgentReadiness::UnsupportedPlatform,
                        Some(REASON_UNSUPPORTED_PLATFORM),
                    )
                } else if program.is_none() {
                    (AgentReadiness::NotInstalled, Some(REASON_NOT_FOUND))
                } else {
                    (AgentReadiness::Ready, None)
                };
                AgentCatalogItem {
                    id: format!("{MANAGED_TERMINAL_PREFIX}{}", profile.provider_id),
                    experience: "terminal",
                    source: "managed",
                    display_name: profile.display_name.to_string(),
                    description: format!("{} in its own terminal.", profile.display_name),
                    icon: profile.provider_id.to_string(),
                    order: index,
                    enabled: true,
                    readiness,
                    reason,
                    version: None,
                    installation_url: None,
                    accepts_launch_prompt: managed_prompt_profile(profile.provider_id).is_some(),
                    can_write_lessons: false,
                    terminal: TerminalAgentDetail {
                        starts_as: profile.program_candidates[0].to_string(),
                        found: program.is_some(),
                        location: program.as_deref().and_then(file_name_of),
                        program: None,
                        launch_args: Vec::new(),
                        probe_args: Vec::new(),
                        editable: false,
                    },
                }
            })
            .collect()
    }

    /// The reviewed profile and the program that starts it, resolved now rather than read from a
    /// cache. Shares executable discovery and overrides with Managed session resume.
    pub(super) fn managed_terminal_program(
        &self,
        store: &Store,
        user_id: &str,
        provider_id: &str,
    ) -> Result<(&'static ManagedSessionResumeProfile, PathBuf), ServiceError> {
        let profile =
            managed_session_resume_profile(canonical_managed_terminal_provider(provider_id))
                .ok_or_else(|| agent_error(REASON_DEFINITION_UNAVAILABLE))?;
        if !MANAGED_TERMINAL_PLATFORMS.contains(&current_platform()) {
            return Err(agent_error(REASON_UNSUPPORTED_PLATFORM));
        }
        let overrides = store
            .harness_executable_paths(user_id)
            .map_err(|_| ServiceError::internal())?;
        let program = self
            .discover_program(
                profile.executable_key,
                profile.program_candidates,
                &overrides,
            )
            .ok_or_else(|| agent_error(REASON_NOT_FOUND))?;
        Ok((profile, program))
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn managed_catalog_does_not_offer_installed_executables_on_an_unsupported_platform() {
        let temp = tempfile::tempdir().unwrap();
        let program = temp.path().join("codex");
        std::fs::write(&program, b"").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        let overrides = HashMap::from([("codex".into(), program.to_str().unwrap().into())]);
        let service = TerminalAgentService::new();
        let codex = |platform| {
            service
                .managed_terminal_items(&overrides, platform)
                .into_iter()
                .find(|item| item.id == "terminal:managed:codex")
                .unwrap()
        };

        assert_eq!(codex(Platform::MacOs).readiness, AgentReadiness::Ready);
        let unsupported = codex(Platform::Windows);
        assert_eq!(unsupported.readiness, AgentReadiness::UnsupportedPlatform);
        assert_eq!(unsupported.reason, Some(REASON_UNSUPPORTED_PLATFORM));
        assert!(!unsupported.terminal.found);
        assert_eq!(unsupported.terminal.location, None);
    }
}

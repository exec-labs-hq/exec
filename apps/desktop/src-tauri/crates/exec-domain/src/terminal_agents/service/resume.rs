use super::super::*;
use super::TerminalAgentService;

impl TerminalAgentService {
    /// Resolve a curated agent into the command line that reopens one of its
    /// own previous sessions.
    ///
    /// Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
    ///
    /// This goes through `resolve_launch` first, so a resume inherits every
    /// check a fresh launch makes - platform, enablement, discovery, and
    /// canonicalization - and then appends tokens from the compiled profile.
    /// The only value that is not compiled in is the session id, and it arrives
    /// having already been proven to be an identifier rather than a flag.
    ///
    /// **Blocking.** Callers are on a worker.
    pub fn resolve_resume_launch(
        &self,
        store: &Store,
        user_id: &str,
        curated_agent_id: &str,
        native_session_id: &str,
    ) -> Result<ResolvedLaunch, ServiceError> {
        let descriptor = curated_agent(curated_agent_id)
            .ok_or_else(|| agent_error(REASON_DEFINITION_UNAVAILABLE))?;
        let profile = descriptor
            .resume
            .ok_or_else(|| agent_error(REASON_DEFINITION_UNAVAILABLE))?;

        let qualified = curated_qualified_id(curated_agent_id);
        let mut launch = self.resolve_launch(store, user_id, &qualified, None)?;

        // A resume replaces the interactive launch argv rather than adding to
        // it: the profile is the complete argument list for this invocation.
        launch.args = profile
            .args
            .iter()
            .map(|arg| match arg {
                ResumeArg::Literal(value) => Ok((*value).to_string()),
                ResumeArg::SessionId => Ok(native_session_id.to_string()),
                // Curated Terminal profiles never accept a provider path.
                // Only the internal Managed-resume path below receives one.
                ResumeArg::SessionPath => Err(agent_error(REASON_DEFINITION_UNAVAILABLE)),
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(launch)
    }

    /// Resolve one prior Managed-agent session to its vendor-native terminal
    /// invocation. This is intentionally an internal resume-only catalog: the
    /// regular creation menu still treats these agents as Managed conversations.
    ///
    /// The source path is accepted only for Pi, whose reviewed resume contract
    /// uses its session file. Callers pass the catalog's revalidated private
    /// path, never a renderer value.
    pub fn resolve_managed_session_resume_launch(
        &self,
        store: &Store,
        user_id: &str,
        provider_id: &str,
        native_session_id: &str,
        source_path: Option<&Path>,
    ) -> Result<ResolvedLaunch, ServiceError> {
        let profile = managed_session_resume_profile(provider_id)
            .ok_or_else(|| agent_error(REASON_DEFINITION_UNAVAILABLE))?;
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
        let args = profile
            .args
            .iter()
            .map(|arg| match arg {
                ResumeArg::Literal(value) => Ok((*value).to_string()),
                ResumeArg::SessionId => Ok(native_session_id.to_string()),
                ResumeArg::SessionPath => source_path
                    .and_then(Path::to_str)
                    .filter(|path| !path.is_empty() && path.len() <= MAX_PROGRAM_CHARS * 4)
                    .map(str::to_string)
                    .ok_or_else(|| agent_error(REASON_DEFINITION_UNAVAILABLE)),
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(ResolvedLaunch {
            program,
            args,
            display_name: profile.display_name.to_string(),
        })
    }

    /// A managed provider can be resumed from Agent sessions only if its
    /// vendor executable is currently discoverable. This is filesystem-only
    /// detection and never runs a version probe on the catalog path.
    pub fn managed_session_resume_is_launchable(
        &self,
        store: &Store,
        user_id: &str,
        provider_id: &str,
    ) -> bool {
        let Some(profile) = managed_session_resume_profile(provider_id) else {
            return false;
        };
        let Ok(overrides) = store.harness_executable_paths(user_id) else {
            return false;
        };
        self.discover_program(
            profile.executable_key,
            profile.program_candidates,
            &overrides,
        )
        .is_some()
    }

    /// Curated agent ids whose program is discoverable on this device.
    ///
    /// Tier 1 only, so this never spawns a process. Enablement is intentionally
    /// not considered: the observability registry owns that policy and only
    /// needs to know which curated programs actually exist, so it does not fill
    /// coverage with agents the person never installed.
    pub fn installed_curated_ids(&self, store: &Store, user_id: &str) -> HashSet<String> {
        let Ok(overrides) = store.harness_executable_paths(user_id) else {
            return HashSet::new();
        };
        let platform = current_platform();
        CURATED_TERMINAL_AGENTS
            .iter()
            .filter(|descriptor| descriptor.platforms.contains(&platform))
            .filter(|descriptor| self.discover_curated(descriptor, &overrides).is_some())
            .map(|descriptor| descriptor.id.to_string())
            .collect()
    }

    /// Curated agent ids that could be launched right now, for surfaces that
    /// need to know whether an action is worth offering.
    ///
    /// Tier 1 only, so this never spawns a process.
    pub fn launchable_curated_ids(&self, store: &Store, user_id: &str) -> Vec<String> {
        let Ok(overrides) = store.harness_executable_paths(user_id) else {
            return Vec::new();
        };
        let Ok(enabled_ids) = store.enabled_harness_ids(user_id) else {
            return Vec::new();
        };
        let platform = current_platform();
        CURATED_TERMINAL_AGENTS
            .iter()
            .filter(|descriptor| descriptor.platforms.contains(&platform))
            .filter(|descriptor| {
                curated_is_enabled(&enabled_ids, &curated_qualified_id(descriptor.id))
            })
            .filter(|descriptor| self.discover_curated(descriptor, &overrides).is_some())
            .map(|descriptor| descriptor.id.to_string())
            .collect()
    }
}

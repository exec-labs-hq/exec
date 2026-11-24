use super::super::*;
use super::TerminalAgentService;

impl TerminalAgentService {
    /// Resolve an opaque id into something spawnable, or explain why not.
    ///
    /// This is the security-critical function in the module. Every launch passes
    /// through it, and it trusts nothing from the caller except the id string.
    /// Resolve an opaque agent id into the program and argv that start it.
    ///
    /// `prompt` is a first message to be delivered by the launch itself, for an
    /// agent whose vendor documents an interactive prompt form. It is refused
    /// rather than dropped: a message that cannot be placed on this command
    /// line must be delivered the other way, and only the caller can do that.
    pub fn resolve_launch(
        &self,
        store: &Store,
        user_id: &str,
        agent_id: &str,
        prompt: Option<&str>,
    ) -> Result<ResolvedLaunch, ServiceError> {
        let parsed = AgentId::parse(agent_id)?;
        match parsed {
            // Chat agents are conversations, not processes. Refusing here means
            // a renderer bug cannot turn a chat harness into an unreviewed
            // terminal launch.
            AgentId::Chat(_) => Err(agent_error(REASON_DEFINITION_UNAVAILABLE)),

            AgentId::CuratedTerminal(id) => {
                let (descriptor, program) = self.launchable_curated(store, user_id, &id)?;
                let mut args: Vec<String> = descriptor
                    .launch_args
                    .iter()
                    .map(|a| a.to_string())
                    .collect();
                if let Some(prompt) = prompt {
                    args.extend(prompt_args(descriptor, prompt)?);
                }
                Ok(ResolvedLaunch {
                    program,
                    args,
                    display_name: descriptor.display_name.to_string(),
                })
            }

            AgentId::ManagedTerminal(id) => {
                let (profile, program) = self.managed_terminal_program(store, user_id, &id)?;
                let args = prompt
                    .map(|text| {
                        super::managed_terminals::managed_prompt_args(profile.provider_id, text)
                    })
                    .transpose()?
                    .unwrap_or_default();
                Ok(ResolvedLaunch {
                    program,
                    args,
                    display_name: profile.display_name.to_string(),
                })
            }

            AgentId::CustomTerminal(id) => {
                let qualified = format!("{CUSTOM_TERMINAL_PREFIX}{id}");
                let stored = store
                    .terminal_agent_definition(user_id, &qualified)
                    .map_err(|_| ServiceError::internal())?
                    .ok_or_else(|| agent_error(REASON_DEFINITION_UNAVAILABLE))?;
                let definition = CustomTerminalAgent::from_stored(&stored)?;
                if !definition.enabled {
                    return Err(agent_error(REASON_DISABLED));
                }
                // Unlike a curated descriptor, a custom program is an arbitrary
                // local path the person nominated. It only becomes launchable by
                // having passed its probe at save time.
                if definition.verified_at.is_none() {
                    return Err(agent_error(REASON_NOT_VERIFIED));
                }
                // Re-check at launch: the file may have been moved, replaced, or
                // stripped of its executable bit since it was saved.
                let program = canonical_executable(&definition.program)
                    .ok_or_else(|| agent_error(REASON_NOT_FOUND))?;
                // A custom agent is a program the person nominated. Exec knows
                // nothing about how it parses arguments, so it is never handed
                // a prompt on its command line.
                if prompt.is_some() {
                    return Err(agent_error(REASON_INVALID));
                }
                Ok(ResolvedLaunch {
                    program,
                    args: definition.launch_args.clone(),
                    display_name: definition.label.clone(),
                })
            }
        }
    }

    /// Resolve an agent into the program and argv for one prompt, one answer,
    /// and exit, for work that runs with no person present.
    ///
    /// Only a curated agent with a reviewed one-shot form qualifies. A custom
    /// agent is a program Exec knows nothing about, so it is never handed a
    /// prompt and reports `no_headless_mode`. The same enablement, platform and
    /// discovery rules as an interactive launch apply.
    pub fn resolve_headless_launch(
        &self,
        store: &Store,
        user_id: &str,
        agent_id: &str,
        prompt: &str,
    ) -> Result<ResolvedLaunch, ServiceError> {
        match AgentId::parse(agent_id)? {
            AgentId::Chat(_) | AgentId::CustomTerminal(_) | AgentId::ManagedTerminal(_) => {
                Err(agent_error(REASON_NO_HEADLESS))
            }
            AgentId::CuratedTerminal(id) => {
                // Asked first so a person is told "not supported" rather than
                // "not installed" for an agent that could never answer anyway.
                if curated_agent(&id).is_some_and(|descriptor| descriptor.headless.is_none()) {
                    return Err(agent_error(REASON_NO_HEADLESS));
                }
                let (descriptor, program) = self.launchable_curated(store, user_id, &id)?;
                Ok(ResolvedLaunch {
                    program,
                    args: headless_args(descriptor, prompt)?,
                    display_name: descriptor.display_name.to_string(),
                })
            }
        }
    }

    /// A curated descriptor that is supported here, enabled, and installed,
    /// with its program resolved now rather than read from a cache.
    ///
    /// Deliberately not required to hold a stored verification: its argv is
    /// compiled and reviewed, and demanding a fresh probe would let a routine
    /// `brew upgrade` brick a working agent behind "please test again".
    fn launchable_curated(
        &self,
        store: &Store,
        user_id: &str,
        curated_id: &str,
    ) -> Result<(&'static CuratedTerminalAgent, PathBuf), ServiceError> {
        let descriptor =
            curated_agent(curated_id).ok_or_else(|| agent_error(REASON_DEFINITION_UNAVAILABLE))?;
        if !descriptor.platforms.contains(&current_platform()) {
            return Err(agent_error(REASON_UNSUPPORTED_PLATFORM));
        }
        let enabled_ids = store
            .enabled_harness_ids(user_id)
            .map_err(|_| ServiceError::internal())?;
        if !curated_is_enabled(&enabled_ids, &curated_qualified_id(curated_id)) {
            return Err(agent_error(REASON_DISABLED));
        }
        let overrides = store
            .harness_executable_paths(user_id)
            .map_err(|_| ServiceError::internal())?;
        let program = self
            .discover_curated(descriptor, &overrides)
            .ok_or_else(|| agent_error(REASON_NOT_FOUND))?;
        Ok((descriptor, program))
    }
}

use super::super::*;
use super::TerminalAgentService;

impl TerminalAgentService {
    /// Probe every discovered curated program whose cache entry is missing or
    /// stale, then bump the revision once if anything changed.
    ///
    /// **Blocking, background.** This is the only place tier 2 runs on its own,
    /// and it is never on the path of a catalog read or a menu open.
    pub fn refresh_versions(&self, store: &Store, user_id: &str) -> Result<(), String> {
        // The one place discovery is allowed to become expensive, because it is
        // already off every interaction path. Capturing here means an agent
        // installed under a version manager becomes discoverable shortly after a
        // Terminal agent surface is first opened, without the menu having waited
        // on a shell to find that out.
        let captured_now = login_environment_if_captured().is_none();
        let _ = login_environment();

        let overrides = store.harness_executable_paths(user_id)?;
        let platform = current_platform();
        // A first capture can change what discovery finds, so the revision has
        // to advance even when no probe result changed.
        let mut changed = captured_now;

        for descriptor in CURATED_TERMINAL_AGENTS {
            if !descriptor.platforms.contains(&platform) {
                continue;
            }
            let Some(program) = self.discover_curated(descriptor, &overrides) else {
                continue;
            };
            if self.cached_probe(&program).is_some() {
                continue;
            }
            let args: Vec<String> = descriptor
                .probe_args
                .iter()
                .map(|a| a.to_string())
                .collect();
            self.probe_and_cache(&program, &args);
            changed = true;
        }

        if changed {
            self.bump_revision();
        }
        Ok(())
    }

    /// Validate a draft and run its probe without persisting anything.
    pub fn test_draft(&self, draft: &TerminalAgentDraft) -> Result<ProbeResult, ServiceError> {
        let validated = ValidatedDraft::new(draft)?;
        Ok(self.probe_and_cache(&validated.program, &validated.probe_args))
    }

    /// Create or replace a custom agent, verifying it inside the same call.
    ///
    /// Verification is not a separate step the caller may skip. The probe runs
    /// here, and a failure writes nothing, so "a saved custom agent was proven
    /// to start" is structurally true rather than protocol-enforced. An earlier
    /// design used single-use signed receipts to enforce the same property; that
    /// defended against nothing, because any caller able to save can call the
    /// preflight immediately beforehand.
    pub fn save_custom(
        &self,
        store: &Store,
        user_id: &str,
        existing_id: Option<&str>,
        draft: &TerminalAgentDraft,
    ) -> Result<String, ServiceError> {
        let validated = ValidatedDraft::new(draft)?;

        let id = match existing_id {
            Some(raw) => match AgentId::parse(raw)? {
                AgentId::CustomTerminal(id) => format!("{CUSTOM_TERMINAL_PREFIX}{id}"),
                // Curated descriptors are compiled. Nothing may overwrite one.
                _ => return Err(agent_error(REASON_INVALID)),
            },
            None => format!("{CUSTOM_TERMINAL_PREFIX}{}", uuid::Uuid::new_v4().simple()),
        };

        let existing = store
            .terminal_agent_definition(user_id, &id)
            .map_err(|_| ServiceError::internal())?;
        if existing_id.is_some() && existing.is_none() {
            return Err(agent_error(REASON_DEFINITION_UNAVAILABLE));
        }

        let probe = self.probe_and_cache(&validated.program, &validated.probe_args);
        if let Some(reason) = probe.reason {
            return Err(agent_error(reason));
        }

        let now = now_seconds();
        let encode =
            |tokens: &[String]| serde_json::to_string(tokens).unwrap_or_else(|_| "[]".to_string());
        store
            .upsert_terminal_agent_definition(
                user_id,
                &StoredTerminalAgent {
                    id: id.clone(),
                    label: validated.label,
                    description: validated.description,
                    program: validated.program.display().to_string(),
                    launch_args_json: encode(&validated.launch_args),
                    probe_args_json: encode(&validated.probe_args),
                    enabled: validated.enabled,
                    verified_at: Some(now),
                    verified_version: probe.version,
                    schema_version: DEFINITION_SCHEMA_VERSION,
                    created_at: existing.map(|row| row.created_at).unwrap_or(now),
                    updated_at: now,
                },
            )
            .map_err(|_| ServiceError::internal())?;

        self.bump_revision();
        Ok(id)
    }

    /// Remove a custom agent. Curated descriptors cannot be removed.
    ///
    /// A live terminal is deliberately left alone: it holds the launch snapshot
    /// it started with, and killing someone's running agent as a side effect of
    /// a settings edit would be a surprise, not a feature.
    pub fn remove_custom(
        &self,
        store: &Store,
        user_id: &str,
        agent_id: &str,
    ) -> Result<(), ServiceError> {
        let AgentId::CustomTerminal(id) = AgentId::parse(agent_id)? else {
            return Err(agent_error(REASON_INVALID));
        };
        let removed = store
            .delete_terminal_agent_definition(user_id, &format!("{CUSTOM_TERMINAL_PREFIX}{id}"))
            .map_err(|_| ServiceError::internal())?;
        if !removed {
            return Err(agent_error(REASON_DEFINITION_UNAVAILABLE));
        }
        self.bump_revision();
        Ok(())
    }

    /// Enable or disable one Terminal agent.
    ///
    /// Curated enablement reuses `harness_enablements`, whose key space is the
    /// namespaced agent id, so there is no second table to drift. See
    /// [`curated_disabled_key`] for why the stored row records the exception.
    pub fn set_enabled(
        &self,
        store: &Store,
        user_id: &str,
        agent_id: &str,
        enabled: bool,
    ) -> Result<(), ServiceError> {
        let now = now_seconds();
        match AgentId::parse(agent_id)? {
            AgentId::CuratedTerminal(id) => {
                let qualified = curated_qualified_id(&id);
                if curated_agent(&id).is_none() {
                    return Err(agent_error(REASON_DEFINITION_UNAVAILABLE));
                }
                store
                    .set_harness_enabled(user_id, &curated_disabled_key(&qualified), !enabled, now)
                    .map_err(|_| ServiceError::internal())?;
            }
            AgentId::CustomTerminal(id) => {
                let updated = store
                    .set_terminal_agent_definition_enabled(
                        user_id,
                        &format!("{CUSTOM_TERMINAL_PREFIX}{id}"),
                        enabled,
                        now,
                    )
                    .map_err(|_| ServiceError::internal())?;
                if !updated {
                    return Err(agent_error(REASON_DEFINITION_UNAVAILABLE));
                }
            }
            AgentId::Chat(_) | AgentId::ManagedTerminal(_) => {
                return Err(agent_error(REASON_INVALID))
            }
        }
        self.bump_revision();
        Ok(())
    }

    /// Record an explicit executable choice for a curated agent.
    ///
    /// Written through the shared override table under the descriptor's
    /// `executable_key`, so the choice is one fact about one binary rather than
    /// a per-experience duplicate.
    pub fn set_curated_executable(
        &self,
        store: &Store,
        user_id: &str,
        agent_id: &str,
        path: Option<&str>,
    ) -> Result<(), ServiceError> {
        let AgentId::CuratedTerminal(id) = AgentId::parse(agent_id)? else {
            return Err(agent_error(REASON_INVALID));
        };
        let descriptor =
            curated_agent(&id).ok_or_else(|| agent_error(REASON_DEFINITION_UNAVAILABLE))?;

        let canonical = match path {
            Some(path) => {
                let trimmed = path.trim();
                if trimmed.is_empty()
                    || trimmed.len() > MAX_PROGRAM_CHARS
                    || !Path::new(trimmed).is_absolute()
                    || trimmed.contains('\0')
                {
                    return Err(agent_error(REASON_INVALID));
                }
                Some(
                    canonical_executable(Path::new(trimmed))
                        .ok_or_else(|| agent_error(REASON_NOT_EXECUTABLE))?
                        .display()
                        .to_string(),
                )
            }
            None => None,
        };

        store
            .set_harness_executable_path(
                user_id,
                descriptor.executable_key,
                canonical.as_deref(),
                now_seconds(),
            )
            .map_err(|_| ServiceError::internal())?;
        self.bump_revision();
        Ok(())
    }
}

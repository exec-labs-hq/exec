use super::super::*;
use super::TerminalAgentService;

impl TerminalAgentService {
    /// Build the renderer-safe Terminal agent catalog.
    ///
    /// **Blocking.** Tier 1 only: this stats files, and never spawns a process,
    /// so opening the workspace menu cannot wait on a program.
    pub fn catalog(&self, store: &Store, user_id: &str) -> Result<TerminalAgentCatalog, String> {
        let overrides = store.harness_executable_paths(user_id)?;
        let enabled_ids = store.enabled_harness_ids(user_id)?;
        let platform = current_platform();
        let mut items = Vec::new();

        for descriptor in CURATED_TERMINAL_AGENTS {
            let qualified = curated_qualified_id(descriptor.id);
            let supported = descriptor.platforms.contains(&platform);
            let program = supported
                .then(|| self.discover_curated(descriptor, &overrides))
                .flatten();
            let cached = program.as_deref().and_then(|path| self.cached_probe(path));

            let (readiness, reason) = if !supported {
                (
                    AgentReadiness::UnsupportedPlatform,
                    Some(REASON_UNSUPPORTED_PLATFORM),
                )
            } else if program.is_none() {
                (AgentReadiness::NotInstalled, Some(REASON_NOT_FOUND))
            } else {
                // Readiness for a curated agent is tier 1 and nothing else: the
                // reviewed program exists and can be executed.
                //
                // A cached probe may downgrade it only when the program failed
                // to *run* - it exited non-zero, or it hung. Those are facts.
                // A missing version string is not, and must never make an
                // installed CLI look broken.
                match cached.as_ref().and_then(|entry| entry.reason) {
                    Some(reason) => (AgentReadiness::Error, Some(reason)),
                    None => (AgentReadiness::Ready, None),
                }
            };

            items.push(AgentCatalogItem {
                id: qualified.clone(),
                experience: "terminal",
                source: "curated",
                display_name: descriptor.display_name.to_string(),
                description: descriptor.description.to_string(),
                icon: descriptor.executable_key.to_string(),
                order: descriptor.order,
                enabled: curated_is_enabled(&enabled_ids, &qualified),
                readiness,
                reason,
                version: cached.and_then(|entry| entry.version),
                installation_url: Some(descriptor.installation_url.to_string()),
                accepts_launch_prompt: descriptor.prompt.is_some(),
                // Memory settings refuse a Droid writer, so it must not be offered.
                can_write_lessons: descriptor.headless.is_some() && descriptor.id != "droid",
                terminal: TerminalAgentDetail {
                    starts_as: std::iter::once(descriptor.program_candidates[0])
                        .chain(descriptor.launch_args.iter().copied())
                        .collect::<Vec<_>>()
                        .join(" "),
                    found: program.is_some(),
                    location: program.as_deref().and_then(file_name_of),
                    // Discovered by Exec, not supplied by the person, so its
                    // full path is not theirs to be shown here.
                    program: None,
                    launch_args: descriptor
                        .launch_args
                        .iter()
                        .map(|a| a.to_string())
                        .collect(),
                    probe_args: descriptor
                        .probe_args
                        .iter()
                        .map(|a| a.to_string())
                        .collect(),
                    editable: false,
                },
            });
        }

        let mut order = 1000u16;
        for stored in store.terminal_agent_definitions(user_id)? {
            let definition = match CustomTerminalAgent::from_stored(&stored) {
                Ok(definition) => definition,
                Err(_) => {
                    // A record this build cannot decode must still be visible.
                    // Skipping it - which this code did, directly beneath a
                    // comment claiming otherwise - makes an agent the person
                    // created vanish from Settings with no way to remove it and
                    // no way to find out why. An unavailable row they can delete
                    // is the entire recovery path.
                    items.push(unreadable_custom_row(&stored, order));
                    order = order.saturating_add(1);
                    continue;
                }
            };
            let program = canonical_executable(&definition.program);
            let (readiness, reason) = if !matches!(platform, Platform::MacOs | Platform::Linux) {
                (
                    AgentReadiness::UnsupportedPlatform,
                    Some(REASON_UNSUPPORTED_PLATFORM),
                )
            } else if program.is_none() {
                (AgentReadiness::NotInstalled, Some(REASON_NOT_FOUND))
            } else if definition.verified_at.is_none() {
                (AgentReadiness::NeedsSetup, Some(REASON_NOT_VERIFIED))
            } else {
                (AgentReadiness::Ready, None)
            };

            items.push(AgentCatalogItem {
                id: definition.id.clone(),
                experience: "terminal",
                source: "custom",
                display_name: definition.label.clone(),
                description: definition
                    .description
                    .clone()
                    .unwrap_or_else(|| "Your terminal agent.".to_string()),
                icon: "custom_terminal".to_string(),
                order,
                enabled: definition.enabled,
                readiness,
                reason,
                version: definition.verified_version.clone(),
                installation_url: None,
                // A custom program's argument parsing is unknown to Exec, so a
                // first message to one is typed, never placed on its argv.
                accepts_launch_prompt: false,
                can_write_lessons: false,
                terminal: TerminalAgentDetail {
                    starts_as: file_name_of(&definition.program).unwrap_or_default(),
                    found: program.is_some(),
                    location: file_name_of(&definition.program),
                    // Their own input, echoed back for the editor.
                    program: Some(definition.program.display().to_string()),
                    launch_args: definition.launch_args.clone(),
                    probe_args: definition.probe_args.clone(),
                    editable: true,
                },
            });
            order = order.saturating_add(1);
        }

        Ok(TerminalAgentCatalog {
            revision: self.revision(),
            items,
            managed_terminals: self.managed_terminal_items(&overrides, platform),
        })
    }
}

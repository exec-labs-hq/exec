use super::super::*;

pub fn curated_qualified_id(curated_id: &str) -> String {
    format!("{CURATED_TERMINAL_PREFIX}{curated_id}")
}

/// Storage key recording that a curated agent was turned *off*.
///
/// Curated Terminal agents are on by default: a person who installed a coding
/// CLI has already opted in, and making them enable it again would be ceremony
/// without a decision. So the stored row records the exception rather than the
/// rule, and there is no row for the agents nobody has touched.
///
/// This helper exists because the write, the catalog projection, and the launch
/// check all have to agree about what "enabled" means. When each computed the
/// sentinel itself, one of them got the polarity backwards and every curated
/// agent refused to launch as "disabled".
pub fn curated_disabled_key(qualified_id: &str) -> String {
    format!("!{qualified_id}")
}

pub fn curated_is_enabled(enabled_ids: &HashSet<String>, qualified_id: &str) -> bool {
    !enabled_ids.contains(&curated_disabled_key(qualified_id))
}

pub fn file_name_of(path: &Path) -> Option<String> {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
}

/// A row for a stored definition this build cannot decode.
///
/// Carries the label, which is plain user text and always readable, and nothing
/// derived from the fields that failed to parse. Its only job is to be visible
/// and removable.
pub fn unreadable_custom_row(stored: &StoredTerminalAgent, order: u16) -> AgentCatalogItem {
    AgentCatalogItem {
        id: stored.id.clone(),
        experience: "terminal",
        source: "custom",
        display_name: stored.label.clone(),
        description: "This agent's settings could not be read.".to_string(),
        icon: "custom_terminal".to_string(),
        order,
        enabled: false,
        readiness: AgentReadiness::Error,
        reason: Some(REASON_INVALID),
        version: None,
        installation_url: None,
        accepts_launch_prompt: false,
        can_write_lessons: false,
        terminal: TerminalAgentDetail {
            starts_as: String::new(),
            found: false,
            location: None,
            program: None,
            launch_args: Vec::new(),
            probe_args: Vec::new(),
            editable: false,
        },
    }
}

//! Roll back tentative browser state when WebKit child creation fails.

use super::BrowserState;

/// Native navigation state is recorded before `add_child` so its callbacks
/// have a destination. Remove that state when the non-transactional child
/// creation fails before the new page can exist.
pub(crate) fn rollback_failed_open(state: &BrowserState, label: &str) {
    // A profile reload closes an existing agent page before creating the new
    // child. If creation fails, its MCP session is still live and the retained
    // navigation model is the snapshot the recreated Console uses to recover.
    if state.is_agent_owned(label) {
        state.set_visible(label, false);
        state.set_frozen(label, false);
        return;
    }
    if let Ok(mut tabs) = state.tabs.lock() {
        tabs.remove(label);
    }
    state.forget_lifecycle(label);
}

#[cfg(test)]
mod tests {
    use super::{rollback_failed_open, BrowserState};
    use crate::browser::nav_history::TabNav;

    #[test]
    fn a_failed_child_creation_removes_its_tentative_open_state() {
        let state = BrowserState::default();
        state
            .tabs
            .lock()
            .unwrap()
            .insert("browser-reload".to_owned(), TabNav::default());

        rollback_failed_open(&state, "browser-reload");

        assert!(!state.tabs.lock().unwrap().contains_key("browser-reload"));
    }

    #[test]
    fn a_failed_agent_profile_reopen_keeps_its_native_snapshot_until_the_session_ends() {
        let state = BrowserState::default();
        let mut page = TabNav::default();
        page.on_navigated("https://example.test/");
        state
            .tabs
            .lock()
            .unwrap()
            .insert("browser-agent-1".to_owned(), page);
        state.retain_for_agent("browser-agent-1");

        rollback_failed_open(&state, "browser-agent-1");

        assert_eq!(state.agent_tab_snapshots(None).unwrap().len(), 1);
        state.release_from_agent("browser-agent-1");
        assert!(state.agent_tab_snapshots(None).unwrap().is_empty());
    }
}

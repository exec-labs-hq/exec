use super::*;

impl SessionIndex {
    /// Every usable entry whose repository identity matches, from file
    /// transcripts, OpenCode, and Antigravity databases alike.
    pub fn rows_for(&self, repository: RepositoryIdentity) -> Vec<IndexEntry> {
        let Ok(mut state) = self.state.lock() else {
            return Vec::new();
        };
        for entry in state.usable.values_mut() {
            if entry.repository.is_none() {
                entry.repository = self.identities.identity(&entry.recorded_cwd);
            }
        }
        for entry in state.opencode.values_mut() {
            if entry.repository.is_none() {
                entry.repository = self.identities.identity(&entry.recorded_cwd);
            }
        }
        for entry in state.antigravity.values_mut() {
            if entry.repository.is_none() {
                entry.repository = self.identities.identity(&entry.recorded_cwd);
            }
        }
        state
            .usable
            .values()
            .chain(state.opencode.values())
            .chain(state.antigravity.values())
            .filter(|entry| entry.repository == Some(repository))
            .cloned()
            .collect()
    }

    /// Every session currently indexed across all providers and all repositories.
    pub fn rows_all(&self) -> Vec<IndexEntry> {
        let Ok(mut state) = self.state.lock() else {
            return Vec::new();
        };
        for entry in state.usable.values_mut() {
            if entry.repository.is_none() {
                entry.repository = self.identities.identity(&entry.recorded_cwd);
            }
        }
        for entry in state.opencode.values_mut() {
            if entry.repository.is_none() {
                entry.repository = self.identities.identity(&entry.recorded_cwd);
            }
        }
        for entry in state.antigravity.values_mut() {
            if entry.repository.is_none() {
                entry.repository = self.identities.identity(&entry.recorded_cwd);
            }
        }
        state
            .usable
            .values()
            .chain(state.opencode.values())
            .chain(state.antigravity.values())
            .filter(|entry| entry.repository.is_some())
            .cloned()
            .collect()
    }
}

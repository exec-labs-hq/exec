//! Console reconciliation and capacity for agent-controlled browser tabs.

use super::{AgentBrowserTabSnapshot, BrowserPageOwner, BrowserState};

impl BrowserState {
    /// Pages still controlled by an agent that `account` may see. A Task page captured for another
    /// account, or while signed out, is absent rather than described.
    pub(crate) fn agent_tab_snapshots(
        &self,
        account: Option<&str>,
    ) -> Result<Vec<AgentBrowserTabSnapshot>, String> {
        let mut snapshots = self.all_agent_tab_snapshots()?;
        snapshots.retain(|snapshot| self.visible_to(&snapshot.label, account));
        Ok(snapshots)
    }

    fn all_agent_tab_snapshots(&self) -> Result<Vec<AgentBrowserTabSnapshot>, String> {
        let labels: Vec<String> = self
            .agent_tabs
            .lock()
            .map_err(|_| "Browser state is unavailable.")?
            .iter()
            .cloned()
            .collect();
        let tabs = self
            .tabs
            .lock()
            .map_err(|_| "Browser state is unavailable.")?;
        let mut snapshots: Vec<AgentBrowserTabSnapshot> = labels
            .into_iter()
            .filter_map(|label| {
                let id = label.strip_prefix("browser-")?;
                let tab = tabs.get(&label)?;
                Some(AgentBrowserTabSnapshot {
                    tab_id: format!("browser:{id}"),
                    url: tab.current().unwrap_or("about:blank").to_owned(),
                    owner: self.owner_of(&label).as_ref().map(BrowserPageOwner::from),
                    label,
                })
            })
            .collect();
        snapshots.sort_by(|left, right| left.label.cmp(&right.label));
        Ok(snapshots)
    }

    /// Aggregate count for capacity display; it names no page and no owner.
    pub(crate) fn agent_tab_count(&self) -> Result<usize, String> {
        Ok(self.all_agent_tab_snapshots()?.len())
    }
}

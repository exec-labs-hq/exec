//! Which agent chat owns which browser tabs.
//!
//! Each agent session (one chat) gets its own tabs, numbered 1, 2, 3 in the
//! order it opened them. A session can reach only its own tabs, so parallel
//! agents never drive each other's pages or the person's. Numbers are never
//! reused within a session, so a stale number cannot land on a newer tab.
//! Calls on one tab run one at a time; calls on different tabs run in parallel.
//!
//! When a session ends its tabs stay open for the person, and no agent can
//! reach them again.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};

use super::capacity::{BrowserTabCapacity, CapacityExceeded, MAX_AGENT_TABS, MAX_TABS_PER_SESSION};
pub(super) use super::session::AgentTab;
use super::session::Session;

/// One chat's reachable tabs and a capacity snapshot from the same lock.
pub(super) struct TabInventory {
    pub(super) tabs: Vec<(u32, String)>,
    pub(super) capacity: BrowserTabCapacity,
}

#[derive(Default)]
pub(super) struct AgentTabs {
    sessions: Mutex<HashMap<String, Session>>,
}

impl AgentTabs {
    /// Reserve the next tab number for `session`, bound to `label`, before the
    /// page exists, so parallel opens cannot overshoot the limits. Confirm it
    /// with `opened`, or release it with `forget`. `is_open` says whether a
    /// label's page still exists; closed tabs free their slot.
    pub(super) fn reserve(
        &self,
        session: &str,
        label: &str,
        is_open: impl Fn(&str) -> bool,
    ) -> Result<u32, CapacityExceeded> {
        let mut sessions = self.lock();
        prune(&mut sessions, &is_open);
        let total: usize = sessions.values().map(|session| session.tabs.len()).sum();
        let (session_active, handles) = sessions
            .get(session)
            .map(|mine| {
                let handles = mine
                    .tabs
                    .iter()
                    .filter(|(_, tab)| !tab.opening)
                    .map(|(number, _)| *number)
                    .collect();
                (mine.tabs.len(), handles)
            })
            .unwrap_or_default();
        let capacity = BrowserTabCapacity::new(session_active, total);
        if session_active >= MAX_TABS_PER_SESSION {
            return Err(CapacityExceeded::Session {
                capacity,
                tabs: handles,
            });
        }
        if total >= MAX_AGENT_TABS {
            return Err(CapacityExceeded::Global {
                capacity,
                tabs: handles,
            });
        }
        let mine = sessions.entry(session.to_owned()).or_default();
        mine.next += 1;
        let tab = AgentTab::opening(label);
        mine.tabs.insert(mine.next, tab);
        Ok(mine.next)
    }

    /// Transfer a completed opening reservation to the session. Returns false
    /// when the session ended while WebKit was creating its page.
    pub(super) fn opened(&self, session: &str, tab: u32) -> bool {
        let mut sessions = self.lock();
        let Some(found) = sessions
            .get_mut(session)
            .and_then(|mine| mine.tabs.get_mut(&tab))
        else {
            return false;
        };
        if !found.opening {
            return false;
        }
        found.opening = false;
        true
    }

    /// `session`'s tab number `tab`, if it is still open.
    pub(super) fn get(
        &self,
        session: &str,
        tab: u32,
        is_open: impl Fn(&str) -> bool,
    ) -> Result<AgentTab, String> {
        let mut sessions = self.lock();
        let found = sessions
            .get_mut(session)
            .and_then(|mine| match mine.tabs.get(&tab) {
                Some(found) if found.opening => None,
                Some(found) if is_open(&found.label) => Some(found.clone()),
                Some(_) => {
                    mine.tabs.remove(&tab);
                    None
                }
                None => None,
            });
        found.ok_or_else(|| {
            format!(
                "This chat has no open browser tab {tab}. Call browser_tabs to list yours, \
                 or browser_open to open one."
            )
        })
    }

    /// `session`'s open tabs and the quota state for this exact ledger snapshot.
    pub(super) fn inventory(&self, session: &str, is_open: impl Fn(&str) -> bool) -> TabInventory {
        let mut sessions = self.lock();
        prune(&mut sessions, &is_open);
        let global_active = sessions.values().map(|session| session.tabs.len()).sum();
        let Some(mine) = sessions.get(session) else {
            return TabInventory {
                tabs: Vec::new(),
                capacity: BrowserTabCapacity::new(0, global_active),
            };
        };
        let tabs = mine
            .tabs
            .iter()
            .filter(|(_, tab)| !tab.opening)
            .map(|(number, tab)| (*number, tab.label.clone()))
            .collect();
        TabInventory {
            tabs,
            capacity: BrowserTabCapacity::new(mine.tabs.len(), global_active),
        }
    }

    /// Stop tracking `session`'s tab number `tab` (it was closed, or never opened).
    pub(super) fn forget(&self, session: &str, tab: u32) {
        if let Some(mine) = self.lock().get_mut(session) {
            mine.tabs.remove(&tab);
        }
    }

    /// `session` ended: release every label once. A page still opening will be
    /// closed when its creator observes that this reservation disappeared.
    pub(super) fn end(&self, session: &str) -> Vec<String> {
        self.lock()
            .remove(session)
            .into_iter()
            .flat_map(|session| session.tabs.into_values())
            .map(|tab| tab.label)
            .collect()
    }

    /// Atomically stop tracking every session retained by this connection.
    pub(super) fn end_all(&self) -> Vec<String> {
        std::mem::take(&mut *self.lock())
            .into_values()
            .flat_map(|session| session.tabs.into_values().map(|tab| tab.label))
            .collect()
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Session>> {
        self.sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

fn prune(sessions: &mut HashMap<String, Session>, is_open: &impl Fn(&str) -> bool) {
    for tabs in sessions.values_mut() {
        tabs.prune(is_open);
    }
}

#[cfg(test)]
#[path = "sessions_tests.rs"]
mod tests;

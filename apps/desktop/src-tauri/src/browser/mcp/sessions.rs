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

pub(super) use super::session::AgentTab;
use super::session::Session;

/// Tabs one chat may keep open at once.
pub(super) const MAX_TABS_PER_SESSION: usize = 8;
/// Agent tabs open at once across every chat.
pub(super) const MAX_AGENT_TABS: usize = 24;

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
    ) -> Result<u32, String> {
        let mut sessions = self.lock();
        for tabs in sessions.values_mut() {
            tabs.prune(&is_open);
        }
        let total: usize = sessions.values().map(|session| session.tabs.len()).sum();
        let mine = sessions.entry(session.to_owned()).or_default();
        if mine.tabs.len() >= MAX_TABS_PER_SESSION {
            return Err(format!(
                "This chat already has {MAX_TABS_PER_SESSION} browser tabs open. Close one \
                 with browser_close first."
            ));
        }
        if total >= MAX_AGENT_TABS {
            return Err("Agents have too many browser tabs open. Close one with \
                 browser_close first."
                .to_owned());
        }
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

    /// `session`'s open tabs, by number.
    pub(super) fn list(&self, session: &str, is_open: impl Fn(&str) -> bool) -> Vec<(u32, String)> {
        let mut sessions = self.lock();
        let Some(mine) = sessions.get_mut(session) else {
            return Vec::new();
        };
        mine.prune(&is_open);
        mine.tabs
            .iter()
            .filter(|(_, tab)| !tab.opening)
            .map(|(number, tab)| (*number, tab.label.clone()))
            .collect()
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

#[cfg(test)]
mod tests {
    use super::*;

    fn open(_: &str) -> bool {
        true
    }

    /// Reserve and confirm, as a successful `browser_open` does.
    fn add(tabs: &AgentTabs, session: &str, label: &str) -> u32 {
        let number = tabs.reserve(session, label, open).unwrap();
        tabs.opened(session, number);
        number
    }

    #[test]
    fn each_chat_numbers_and_reaches_only_its_own_tabs() {
        let tabs = AgentTabs::default();
        assert_eq!(add(&tabs, "a", "browser-1"), 1);
        assert_eq!(add(&tabs, "a", "browser-2"), 2);
        assert_eq!(add(&tabs, "b", "browser-3"), 1);
        assert_eq!(tabs.get("a", 2, open).unwrap().label, "browser-2");
        assert_eq!(tabs.get("b", 1, open).unwrap().label, "browser-3");
        assert!(tabs.get("b", 2, open).is_err(), "b never opened a tab 2");
        assert_eq!(
            tabs.list("a", open),
            [(1, "browser-1".to_owned()), (2, "browser-2".to_owned())]
        );
    }

    #[test]
    fn numbers_are_never_reused_within_a_chat() {
        let tabs = AgentTabs::default();
        add(&tabs, "a", "browser-1");
        tabs.forget("a", 1);
        assert_eq!(add(&tabs, "a", "browser-2"), 2);
        assert!(tabs.get("a", 1, open).is_err());
    }

    #[test]
    fn a_tab_the_person_closed_is_gone_and_frees_its_slot() {
        let tabs = AgentTabs::default();
        for n in 0..MAX_TABS_PER_SESSION {
            add(&tabs, "a", &format!("browser-{n}"));
        }
        assert!(tabs.reserve("a", "browser-extra", open).is_err());
        let all_but_first = |label: &str| label != "browser-0";
        assert!(tabs.get("a", 1, all_but_first).is_err());
        assert!(tabs.reserve("a", "browser-extra", all_but_first).is_ok());
    }

    #[test]
    fn the_total_across_chats_is_bounded() {
        let tabs = AgentTabs::default();
        for n in 0..MAX_AGENT_TABS {
            let session = format!("s{}", n / MAX_TABS_PER_SESSION);
            add(&tabs, &session, &format!("browser-{n}"));
        }
        assert!(tabs.reserve("fresh", "browser-extra", open).is_err());
    }

    #[test]
    fn an_ended_chat_can_no_longer_reach_its_tabs() {
        let tabs = AgentTabs::default();
        add(&tabs, "a", "browser-1");
        tabs.end("a");
        assert!(tabs.get("a", 1, open).is_err());
        assert!(tabs.list("a", open).is_empty());
    }

    #[test]
    fn ending_a_chat_returns_its_open_pages_and_frees_the_agent_cap() {
        let tabs = AgentTabs::default();
        for n in 0..MAX_AGENT_TABS {
            let session = format!("s{}", n / MAX_TABS_PER_SESSION);
            add(&tabs, &session, &format!("browser-{n}"));
        }

        let released = tabs.end("s0");

        assert_eq!(
            released,
            (0..MAX_TABS_PER_SESSION)
                .map(|n| format!("browser-{n}"))
                .collect::<Vec<_>>()
        );
        assert!(tabs.reserve("fresh", "browser-extra", open).is_ok());
    }

    #[test]
    fn ending_a_chat_returns_an_opening_reservation() {
        let tabs = AgentTabs::default();
        let number = tabs.reserve("a", "browser-opening", open).unwrap();

        assert_eq!(tabs.end("a"), ["browser-opening"]);
        assert!(!tabs.opened("a", number));
    }

    #[test]
    fn ending_every_chat_drains_each_retained_label_once() {
        let tabs = AgentTabs::default();
        add(&tabs, "a", "browser-1");
        add(&tabs, "a", "browser-2");
        add(&tabs, "b", "browser-3");

        let mut released = tabs.end_all();
        released.sort();

        assert_eq!(released, ["browser-1", "browser-2", "browser-3"]);
        assert!(tabs.end_all().is_empty());
    }

    #[test]
    fn a_tab_still_opening_survives_a_parallel_open_and_is_not_yet_reachable() {
        let tabs = AgentTabs::default();
        let nothing_open = |_: &str| false;
        let first = tabs.reserve("a", "browser-1", nothing_open).unwrap();
        let second = tabs.reserve("a", "browser-2", nothing_open).unwrap();
        assert!(
            tabs.get("a", first, open).is_err(),
            "not usable until opened"
        );
        tabs.opened("a", first);
        tabs.opened("a", second);
        assert_eq!(tabs.get("a", first, open).unwrap().label, "browser-1");
        assert_eq!(tabs.list("a", open).len(), 2);
    }
}

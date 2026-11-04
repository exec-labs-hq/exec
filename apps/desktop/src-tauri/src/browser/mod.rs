//! The native surface behind the built-in browser tab.
//!
//! Rust owns one child WebKit webview per open browser tab, positioned exactly
//! over the tab body by the React chrome. This module is deliberately thin and
//! engine-shaped: it creates, moves, navigates, and destroys that webview and
//! reports live state back over an event, and nothing more. The address bar,
//! the settings page, and the import flow are all engine-agnostic and live in
//! the UI, so a later phase can replace this WebKit surface with a Chromium+CDP
//! one without touching them.
//!
//! ```text
//!   UI hole rect ── browser_set_bounds ────┐
//!   tab shown ───── browser_set_visible ───┤
//!   open menus ──── browser_snapshot ──────┤
//!   url / nav ───── browser_navigate ──────┼──▶  child WKWebView (this module)
//!   back/forward ── browser_back/forward ──┤          │
//!   unmount ─────── browser_close ─────────┘          ▼
//!                                           emit 'browser://<label>/state'
//! ```
//!
//! A tab's webview lives in exactly one window at a time: the console, or the
//! tab's own popout (`popout.rs`). Only the hosting window may size or show it.
//! Agents open their own tabs from Rust (`mcp`), hidden until the person shows one.
//!
//! The person's data (history, saved passwords) lives in `profile`, `history`,
//! and `passwords`. The surface only reports page loads to them and hands each
//! new tab the WebKit configuration `passwords::page` builds.

mod access;
mod account_watch;
mod actions;
mod closing;
mod data;
mod history;
mod import;
mod inspector;
mod main_thread;
pub(crate) mod mcp;
#[cfg(target_os = "macos")]
pub(crate) mod native_view;
mod nav_history;
mod opening;
mod owner;
mod page_zoom;
pub(crate) use page_zoom::to_logical as logical_page_rect;
mod passwords;
mod popout;
mod profile;
mod reclaim;
mod reload;
mod retry;
mod snapshot;
mod task_commands;
mod task_resources;
mod webview;

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

// Glob re-export so the hidden items `#[tauri::command]` generates alongside
// each function travel with them; `generate_handler!` resolves those siblings.
pub(crate) use access::AccountFence;
pub use actions::*;
pub use closing::*;
pub use data::*;
pub use history::*;
pub use import::*;
pub(crate) use inspector::keep_detached;
pub(crate) use main_thread::on_main_and_wait;
pub use owner::{BrowserPageOwner, PageUnavailable, TaskBrowserPage};
pub use passwords::*;
pub use popout::*;
pub use profile::commands::*;
pub(crate) use profile::resume_removals;
pub use profile::BrowserProfile;
pub(crate) use reclaim::reclaim_stale_account_pages;
pub(crate) use reload::release_all_tabs;
pub use snapshot::*;
pub use task_commands::*;
pub use webview::*;

use nav_history::TabNav;

/// The persistent data store of the first browser profile, kept separate from
/// the app's own store. Every later profile has its own (see `profile`).
///
/// Cookies, cache, and site data for the browser live in these stores and
/// nowhere near the console window that holds the person's Exec sign-in. That
/// isolation is what makes "Clear browsing data" and "Import from your
/// browser" safe: they touch only a profile's store, and can never reach the
/// app's own session. Every tab of a profile passes its store's identifier, so
/// its tabs share one cookie jar and an imported sign-in is visible across
/// them. The bytes are an opaque, stable id; changing them would strand the
/// existing store, so they are frozen.
pub(crate) const BROWSER_DATA_STORE_ID: [u8; 16] = *b"exec.builtin.brw";

/// The webview position and size, in logical pixels relative to the console
/// window content, as measured by the React chrome's placeholder hole.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Live state pushed to the UI over `browser://<label>/state`.
///
/// `url` and `loading` are authoritative, driven by the webview's own
/// navigation and page-load callbacks. `title` is the page's own title, or its
/// address until it sets one. `can_go_back` / `can_go_forward` come from the
/// shell-owned navigation model, which tracks the moves made through this chrome.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserSurfaceState {
    pub url: String,
    pub title: String,
    pub loading: bool,
    pub can_go_back: bool,
    pub can_go_forward: bool,
}

/// A page still owned by a running agent chat. The Console reconciles this
/// bounded native snapshot after registering its event listeners, so an event
/// that arrived before the renderer was ready cannot leave a hidden page
/// without a workspace tab.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentBrowserTabSnapshot {
    tab_id: String,
    label: String,
    url: String,
    /// The Personal Task that owns this page, when native captured one. Such a page is registered
    /// quietly: it has no project placement and never reveals a panel on its own.
    owner: Option<BrowserPageOwner>,
}

/// Per-tab navigation state, keyed by the webview label the UI minted. Managed
/// by Tauri so every `browser_*` command shares one source of truth, and a
/// closed tab's entry is removed with the webview.
#[derive(Default)]
pub struct BrowserState {
    tabs: Mutex<HashMap<String, TabNav>>,
    /// Labels with one bounded native close retry worker in flight and the
    /// owner that receives its terminal outcome.
    release_retries: Mutex<HashMap<String, retry::CloseRetryOwner>>,
    /// Native pages whose agent chat still controls them.
    agent_tabs: Mutex<HashSet<String>>,
    /// A page last shown by browser chrome. A session end keeps this page for
    /// the person and reclaims hidden pages immediately.
    visible_tabs: Mutex<HashSet<String>>,
    /// Pages stepped aside while floating app UI covers their hole.
    frozen_tabs: Mutex<HashSet<String>>,
    /// Verified Personal owners captured when an agent opened a page (`owner.rs`).
    owners: Mutex<HashMap<String, owner::OwnedPage>>,
}

impl BrowserState {
    pub(crate) fn set_visible(&self, label: &str, visible: bool) {
        if let Ok(mut tabs) = self.visible_tabs.lock() {
            if visible {
                tabs.insert(label.to_owned());
            } else {
                tabs.remove(label);
            }
        }
    }

    pub(crate) fn is_visible(&self, label: &str) -> bool {
        self.visible_tabs
            .lock()
            .is_ok_and(|tabs| tabs.contains(label))
    }

    pub(crate) fn set_frozen(&self, label: &str, frozen: bool) {
        if let Ok(mut tabs) = self.frozen_tabs.lock() {
            if frozen {
                tabs.insert(label.to_owned());
            } else {
                tabs.remove(label);
            }
        }
    }

    pub(crate) fn is_frozen(&self, label: &str) -> bool {
        self.frozen_tabs
            .lock()
            .is_ok_and(|tabs| tabs.contains(label))
    }

    /// Whether the native child webview should be shown on screen right now.
    pub(crate) fn should_show(&self, label: &str) -> bool {
        self.is_visible(label) && !self.is_frozen(label)
    }

    pub(crate) fn retain_for_agent(&self, label: &str) {
        if let Ok(mut tabs) = self.agent_tabs.lock() {
            tabs.insert(label.to_owned());
        }
    }

    pub(crate) fn is_agent_owned(&self, label: &str) -> bool {
        self.agent_tabs
            .lock()
            .is_ok_and(|tabs| tabs.contains(label))
    }

    pub(crate) fn release_from_agent(&self, label: &str) {
        if let Ok(mut tabs) = self.agent_tabs.lock() {
            tabs.remove(label);
        }
    }

    pub(crate) fn forget_lifecycle(&self, label: &str) {
        self.release_from_agent(label);
        self.forget_owner(label);
        self.set_visible(label, false);
        self.set_frozen(label, false);
    }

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

#[cfg(test)]
mod tests {
    use super::{BrowserState, TabNav};

    #[test]
    fn native_snapshot_includes_only_pages_still_owned_by_agents() {
        let state = BrowserState::default();
        let mut page = TabNav::default();
        page.on_navigated("https://example.test/");
        state
            .tabs
            .lock()
            .unwrap()
            .insert("browser-agent-1".to_owned(), page);
        state.retain_for_agent("browser-agent-1");

        let snapshot = state.agent_tab_snapshots(None).unwrap();

        assert_eq!(snapshot.len(), 1);
        assert_eq!(snapshot[0].tab_id, "browser:agent-1");
        assert_eq!(snapshot[0].url, "https://example.test/");
        state.release_from_agent("browser-agent-1");
        assert!(state.agent_tab_snapshots(None).unwrap().is_empty());
    }

    #[test]
    fn visibility_distinguishes_a_person_viewing_the_page_from_a_hidden_page() {
        let state = BrowserState::default();

        state.set_visible("browser-agent-1", true);
        assert!(state.is_visible("browser-agent-1"));
        assert!(state.should_show("browser-agent-1"));
        state.set_visible("browser-agent-1", false);

        assert!(!state.is_visible("browser-agent-1"));
        assert!(!state.should_show("browser-agent-1"));
    }

    #[test]
    fn a_frozen_page_stays_hidden_across_visibility_updates_until_unfrozen() {
        let state = BrowserState::default();

        state.set_frozen("browser-1", true);
        state.set_visible("browser-1", true);
        assert!(state.is_visible("browser-1"));
        assert!(!state.should_show("browser-1"));

        state.set_frozen("browser-1", false);
        assert!(state.should_show("browser-1"));

        state.forget_lifecycle("browser-1");
        assert!(!state.is_frozen("browser-1"));
        assert!(!state.should_show("browser-1"));
    }
}

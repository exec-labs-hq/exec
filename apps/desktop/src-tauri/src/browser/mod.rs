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
//!   tab active ──── browser_set_visible ───┤
//!   open menus ──── browser_snapshot ──────┤
//!   url / nav ───── browser_navigate ──────┼──▶  child WKWebView (this module)
//!   back/forward ── browser_back/forward ──┤          │
//!   unmount ─────── browser_close ─────────┘          ▼
//!                                           emit 'browser://<label>/state'
//! ```
//!
//! A tab's webview lives in exactly one window at a time: the console, or the
//! tab's own popout (`popout.rs`). Only the hosting window may size or show it.
//!
//! The person's data (history, saved passwords) lives in `profile`, `history`,
//! and `passwords`. The surface only reports page loads to them and hands each
//! new tab the WebKit configuration `passwords::page` builds.

mod actions;
mod closing;
mod data;
mod history;
mod import;
mod inspector;
mod main_thread;
pub(crate) mod mcp;
mod nav_history;
mod passwords;
mod popout;
mod profile;
mod snapshot;
mod webview;

use std::collections::HashMap;
use std::sync::{Condvar, Mutex};

use serde::{Deserialize, Serialize};

// Glob re-export so the hidden items `#[tauri::command]` generates alongside
// each function travel with them; `generate_handler!` resolves those siblings.
pub use actions::*;
pub(crate) use closing::release_all_tabs;
pub use closing::*;
pub use data::*;
pub use history::*;
pub use import::*;
pub use passwords::*;
pub use popout::*;
pub use profile::commands::*;
pub(crate) use profile::resume_removals;
pub use profile::BrowserProfile;
pub use snapshot::*;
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

/// Per-tab navigation state, keyed by the webview label the UI minted. Managed
/// by Tauri so every `browser_*` command shares one source of truth, and a
/// closed tab's entry is removed with the webview.
#[derive(Default)]
pub struct BrowserState {
    tabs: Mutex<HashMap<String, TabNav>>,
    active_label: Mutex<Option<String>>,
    active_changed: Condvar,
}

impl BrowserState {
    pub(crate) fn set_active(&self, label: Option<String>) {
        if let Ok(mut active) = self.active_label.lock() {
            *active = label;
            self.active_changed.notify_all();
        }
    }

    pub(crate) fn active_label(&self) -> Option<String> {
        self.active_label.lock().ok()?.clone()
    }

    pub(crate) fn wait_for_active_label(&self, label: &str, timeout: std::time::Duration) -> bool {
        let Ok(active) = self.active_label.lock() else {
            return false;
        };
        if active.as_deref() == Some(label) {
            return true;
        }
        let Ok((active, _)) = self
            .active_changed
            .wait_timeout_while(active, timeout, |active| active.as_deref() != Some(label))
        else {
            return false;
        };
        active.as_deref() == Some(label)
    }
}

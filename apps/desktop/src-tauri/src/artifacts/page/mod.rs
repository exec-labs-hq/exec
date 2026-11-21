//! Artifact pages: each shown artifact runs in its own native WebKit child view.
//!
//! ```text
//!   Console ── artifact_project_open ─────────▶ token (one authorized view)
//!   Console ── artifact_page_open(token, rect) ─▶ label: child WKWebView over the tab's hole
//!                                                    │ exec-page://<key>/<path>
//!                                                    ▼
//!                                   scheme_mac: this page's own scheme handler
//!                                                    │ bounded read, off the main thread
//!                                                    ▼
//!                                   respond::serve: the artifact's real files
//! ```
//!
//! Invariants:
//! - The scheme is registered on each page's own WebKit configuration, never with Tauri. Tauri
//!   therefore treats the page as a remote origin, and no capability grants a remote origin any
//!   command: artifact code can never call into Exec.
//! - The origin key binds the canonical worktree and artifact id, retaining storage across opens,
//!   versions, and saving a draft. A duplicate has a new id and starts with empty storage.
//! - A page shows one artifact for its whole life and navigates only within its own origin.
//!   Web links open in Exec's browser; every other destination is refused.
//! - Pages share one persistent data store, apart from the Console's and the browser's.
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use sha2::{Digest, Sha256};
use tauri::http::{Request, Response, StatusCode};

pub(crate) mod commands;
mod inject;
pub(crate) mod inspect;
mod inspect_output;
mod inspect_pages;
#[cfg(target_os = "macos")]
mod links_mac;
mod mime;
mod reads;
mod respond;
#[cfg(target_os = "macos")]
mod scheme_mac;
pub(crate) mod session;
mod webview;

use crate::artifacts::state::ArtifactState;
use reads::ReadAdmission;
use session::{PageSession, SessionRegistry};

/// The page scheme. Known only to artifact page webviews, never registered with Tauri.
pub(crate) const SCHEME: &str = "exec-page";
/// The persistent WebKit store every artifact page uses. The bytes are an opaque, stable id;
/// changing them would strand the web storage pages have saved, so they are frozen.
const DATA_STORE_ID: [u8; 16] = *b"exec.artifact.pg";
/// Pages for the person's tabs at once; each is a WebKit process.
const MAX_PERSON_PAGES: usize = 16;

/// The Console theme an artifact page styles itself from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Theme {
    Dark,
    Light,
}

impl Theme {
    pub(crate) fn parse(value: &str) -> Option<Self> {
        match value {
            "dark" => Some(Self::Dark),
            "light" => Some(Self::Light),
            _ => None,
        }
    }

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Dark => "dark",
            Self::Light => "light",
        }
    }
}

/// Who a page is for. An agent's page is hidden and never acts on the person's behalf:
/// it opens no browser tabs and saves no downloads.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Viewer {
    Person,
    Agent,
}

#[derive(Clone)]
pub(crate) struct OpenPage {
    pub(crate) session: Arc<PageSession>,
    pub(crate) key: String,
    pub(crate) viewer: Viewer,
    /// The current document has finished loading.
    pub(crate) loaded: bool,
}

/// Every open artifact page, keyed by the webview label Rust minted for it.
#[derive(Default)]
pub(crate) struct ArtifactPages {
    pub(crate) sessions: SessionRegistry,
    open: Mutex<HashMap<String, OpenPage>>,
    reads: ReadAdmission,
    light: AtomicBool,
    next_label: AtomicU64,
    pub(crate) inspections: inspect::Inspections,
}

impl ArtifactPages {
    fn pages(&self) -> MutexGuard<'_, HashMap<String, OpenPage>> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Record a page about to be created and return its new label and origin key.
    pub(crate) fn reserve(
        &self,
        session: Arc<PageSession>,
        viewer: Viewer,
    ) -> Result<(String, String), String> {
        let mut pages = self.pages();
        let shown = pages.values().filter(|page| page.viewer == viewer).count();
        if viewer == Viewer::Person && shown >= MAX_PERSON_PAGES {
            return Err("Too many artifacts are open. Close one, then try again.".to_owned());
        }
        let prefix = match viewer {
            Viewer::Person => "artifact-page",
            Viewer::Agent => "artifact-agent-page",
        };
        let label = format!(
            "{prefix}-{}",
            self.next_label.fetch_add(1, Ordering::Relaxed)
        );
        let key = session.origin_key();
        pages.insert(
            label.clone(),
            OpenPage {
                session,
                key: key.clone(),
                viewer,
                loaded: false,
            },
        );
        Ok((label, key))
    }

    pub(crate) fn page(&self, label: &str) -> Option<OpenPage> {
        self.pages().get(label).cloned()
    }

    /// Point a page at another view of the same artifact. A different artifact would be a
    /// different origin, so it needs a page of its own.
    pub(crate) fn show_view(&self, label: &str, session: Arc<PageSession>) -> Result<(), String> {
        let mut pages = self.pages();
        let page = pages
            .get_mut(label)
            .ok_or_else(|| "This artifact page is no longer open.".to_owned())?;
        if session.origin_key() != page.key {
            return Err("This page shows a different artifact.".to_owned());
        }
        page.session = session;
        page.loaded = false;
        Ok(())
    }

    pub(crate) fn set_loaded(&self, label: &str, loaded: bool) {
        if let Some(page) = self.pages().get_mut(label) {
            page.loaded = loaded;
        }
    }

    pub(crate) fn forget(&self, label: &str) {
        self.pages().remove(label);
    }

    pub(crate) fn forget_where(&self, mut should_forget: impl FnMut(&str) -> bool) {
        for label in self.labels(Viewer::Person) {
            if should_forget(&label) {
                self.forget(&label);
            }
        }
    }

    pub(crate) fn labels(&self, viewer: Viewer) -> Vec<String> {
        self.pages()
            .iter()
            .filter(|(_, page)| page.viewer == viewer)
            .map(|(label, _)| label.clone())
            .collect()
    }

    pub(crate) fn all_labels(&self) -> Vec<String> {
        self.pages().keys().cloned().collect()
    }

    pub(crate) fn theme(&self) -> Theme {
        if self.light.load(Ordering::Relaxed) {
            Theme::Light
        } else {
            Theme::Dark
        }
    }

    pub(crate) fn set_theme(&self, theme: Theme) {
        self.light.store(theme == Theme::Light, Ordering::Relaxed);
    }
}

/// A worktree-scoped storage origin. Callers canonicalize the worktree before admission.
/// Copied repository IDs share storage only within that canonical worktree.
pub(crate) fn origin_key(worktree: &std::path::Path, artifact_id: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(b"exec-artifact-origin:v2:");
    hash.update(worktree.as_os_str().as_encoded_bytes());
    hash.update([0]);
    hash.update(artifact_id.as_bytes());
    let digest = hash.finalize();
    digest[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Answer one request from page `label`. File work runs on a bounded worker, never on the
/// WebKit callback thread; `respond` is called exactly once, possibly before this returns.
pub(crate) fn answer(
    state: Arc<ArtifactState>,
    label: String,
    request: Request<Vec<u8>>,
    respond: impl FnOnce(Response<Vec<u8>>) + Send + 'static,
) {
    let bytes = respond::request_bytes(&request);
    let pages = state.clone();
    state.pages.reads.dispatch(
        bytes,
        move || match pages.pages.page(&label) {
            Some(page) => respond::serve(&page.session, &page.key, pages.pages.theme(), &request),
            None => respond::status(StatusCode::NOT_FOUND),
        },
        respond,
        |job| {
            tauri::async_runtime::spawn_blocking(job);
        },
    );
}

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;

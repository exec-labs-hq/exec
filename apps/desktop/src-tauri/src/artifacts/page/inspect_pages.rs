//! The hidden pages `artifact_inspect` renders artifacts in, one per agent chat and artifact.
//!
//! Bounded: at most `MAX_AGENT_PAGES` pages, the least recently used closed first, and every
//! page closed after `IDLE` without use. Runs on tool worker threads only; `Inspections` is
//! never locked on the main thread, so holding it while the main thread builds a page is safe.
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager};

use super::session::PageSession;
use super::webview::{self, page_url, PageSpec};
use super::Viewer;
use crate::artifacts::state::ArtifactState;
use crate::browser::on_main_and_wait;

const MAX_AGENT_PAGES: usize = 2;
const IDLE: Duration = Duration::from_secs(120);
const MAIN_THREAD_WAIT: Duration = Duration::from_secs(5);
const LOAD_WAIT: Duration = Duration::from_secs(5);
const LOAD_POLL: Duration = Duration::from_millis(50);
/// A realistic viewport, since layout, visible text, and element positions depend on it.
const PAGE_SIZE: (f64, f64) = (1280.0, 800.0);
const CONSOLE_WINDOW: &str = "console";

struct Inspection {
    label: String,
    /// The view the page shows; a different one is loaded in place before the next action.
    revision: String,
    session: Arc<PageSession>,
    used: Instant,
}

impl Inspection {
    fn same_origin(&self, session: &PageSession) -> bool {
        self.session.origin_key() == session.origin_key()
    }

    fn needs_reload(&self, session: &PageSession, revision: &str, reload: bool) -> bool {
        reload || self.revision != revision || *self.session != *session
    }
}

#[derive(Default)]
pub(crate) struct Inspections {
    pages: Mutex<HashMap<String, Inspection>>,
    reaping: AtomicBool,
    active: AtomicBool,
}

/// One fail-fast lease covers page selection, loading, action, diagnostics, and eviction.
/// This intentionally serializes inspection globally: no queued workers or active-page eviction.
pub(super) struct InspectionPermit<'a>(&'a AtomicBool);
impl Drop for InspectionPermit<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl Inspections {
    pub(super) fn try_enter(&self) -> Result<InspectionPermit<'_>, String> {
        self.active
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .map(|_| InspectionPermit(&self.active))
            .map_err(|_| "Another artifact inspection is running. Try again shortly.".to_owned())
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Inspection>> {
        self.pages.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The agent page for `page_key`, showing `revision`: reused, reloaded in place, or created.
pub(super) fn ensure_page(
    app: &AppHandle,
    state: &ArtifactState,
    page_key: &str,
    session: Arc<PageSession>,
    revision: &str,
    reload: bool,
) -> Result<String, String> {
    let mut pages = state.pages.inspections.lock();
    if let Some(page) = pages.get_mut(page_key) {
        if app.get_webview(&page.label).is_some() && page.same_origin(&session) {
            page.used = Instant::now();
            if page.needs_reload(&session, revision, reload) {
                load_in_place(app, state, &page.label, session.clone())?;
                page.session = session;
                page.revision = revision.to_owned();
            }
            return Ok(page.label.clone());
        }
        let gone = page.label.clone();
        close_page(app, state, &gone);
        pages.remove(page_key);
    }
    if pages.len() >= MAX_AGENT_PAGES {
        let oldest = pages
            .iter()
            .min_by_key(|(_, page)| page.used)
            .map(|(key, _)| key.clone());
        if let Some(page) = oldest.and_then(|key| pages.remove(&key)) {
            close_page(app, state, &page.label);
        }
    }
    let label = create_page(app, state, session.clone())?;
    pages.insert(
        page_key.to_owned(),
        Inspection {
            label: label.clone(),
            revision: revision.to_owned(),
            session,
            used: Instant::now(),
        },
    );
    Ok(label)
}

fn load_in_place(
    app: &AppHandle,
    state: &ArtifactState,
    label: &str,
    session: Arc<PageSession>,
) -> Result<(), String> {
    let entry = session.entry.clone();
    state.pages.show_view(label, session)?;
    let key = state.pages.page(label).ok_or("The page closed.")?.key;
    let url = page_url(&key, &entry)?;
    let (main_app, main_label) = (app.clone(), label.to_owned());
    on_main_and_wait(
        app,
        MAIN_THREAD_WAIT,
        "Exec did not reload the page in time.",
        move |done| {
            let result = main_app
                .get_webview(&main_label)
                .ok_or_else(|| "The page closed.".to_owned())
                .and_then(|page| page.navigate(url).map_err(|error| error.to_string()));
            let _ = done.send(result);
        },
    )?
}

fn create_page(
    app: &AppHandle,
    state: &ArtifactState,
    session: Arc<PageSession>,
) -> Result<String, String> {
    let entry = session.entry.clone();
    let (label, key) = state.pages.reserve(session, Viewer::Agent)?;
    let url = match page_url(&key, &entry) {
        Ok(url) => url,
        Err(error) => {
            state.pages.forget(&label);
            return Err(error);
        }
    };
    let (main_app, main_label) = (app.clone(), label.clone());
    let created = on_main_and_wait(
        app,
        MAIN_THREAD_WAIT,
        "Exec did not open the page in time.",
        move |done| {
            let result = (|| {
                let window = main_app
                    .get_window(CONSOLE_WINDOW)
                    .ok_or_else(|| "The Exec window is not open.".to_owned())?;
                let spec = PageSpec {
                    label: &main_label,
                    key: &key,
                    viewer: Viewer::Agent,
                    url,
                };
                let (width, height) = PAGE_SIZE;
                let page = webview::open(
                    &main_app,
                    &window,
                    spec,
                    LogicalPosition::new(0.0, 0.0).into(),
                    LogicalSize::new(width, height).into(),
                )?;
                // Hidden in the same main-thread turn it was added, so it never paints.
                page.hide().map_err(|error| error.to_string())
            })();
            let _ = done.send(result);
        },
    )
    .and_then(|result| result);
    if let Err(error) = created {
        // A page that appears after the wait gave up must not linger: close it once the
        // main thread gets there, which is after the creation it is queued behind.
        let (late_app, late_label) = (app.clone(), label.clone());
        let _ = app.run_on_main_thread(move || {
            if let Some(page) = late_app.get_webview(&late_label) {
                webview::close(&page);
            }
        });
        state.pages.forget(&label);
        return Err(error);
    }
    Ok(label)
}

fn close_page(app: &AppHandle, state: &ArtifactState, label: &str) {
    if let Some(page) = app.get_webview(label) {
        webview::close(&page);
    }
    state.pages.forget(label);
}

pub(super) fn wait_until_loaded(state: &ArtifactState, label: &str) -> Result<(), String> {
    let deadline = Instant::now() + LOAD_WAIT;
    loop {
        match state.pages.page(label) {
            Some(page) if page.loaded => return Ok(()),
            Some(_) => {}
            None => return Err("The page closed.".to_owned()),
        }
        if Instant::now() >= deadline {
            return Err("The artifact page did not finish loading. Try again.".to_owned());
        }
        thread::sleep(LOAD_POLL);
    }
}

/// Keep one reaper alive while agent pages exist; it closes each page left idle for `IDLE`.
pub(super) fn schedule_reaper(app: &AppHandle, state: &Arc<ArtifactState>) {
    if state.pages.inspections.reaping.swap(true, Ordering::AcqRel) {
        return;
    }
    let (app, state) = (app.clone(), state.clone());
    thread::spawn(move || loop {
        thread::sleep(IDLE);
        let Ok(_operation) = state.pages.inspections.try_enter() else {
            continue;
        };
        let idle: Vec<String> = {
            let mut pages = state.pages.inspections.lock();
            let keys: Vec<String> = pages
                .iter()
                .filter(|(_, page)| page.used.elapsed() >= IDLE)
                .map(|(key, _)| key.clone())
                .collect();
            keys.iter()
                .filter_map(|key| pages.remove(key))
                .map(|page| page.label)
                .collect()
        };
        for label in idle {
            close_page(&app, &state, &label);
        }
        if !state.pages.inspections.lock().is_empty() {
            continue;
        }
        state
            .pages
            .inspections
            .reaping
            .store(false, Ordering::Release);
        // A page added between the check and the store would otherwise have no reaper.
        let empty = state.pages.inspections.lock().is_empty();
        if empty || state.pages.inspections.reaping.swap(true, Ordering::AcqRel) {
            return;
        }
    });
}

#[cfg(test)]
#[path = "inspect_pages_tests.rs"]
mod tests;

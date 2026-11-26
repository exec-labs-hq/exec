//! The `artifact_page_*` commands: the Console places, freezes, and releases artifact pages.
//!
//! Sync commands run on the main thread, where WebKit work belongs. Every command addresses a
//! page by the label Rust minted for it, and only the window hosting a page may drive it, so
//! no command here can reach another webview.
use std::sync::Arc;

use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, State, Window};

use super::webview::{self, page_url, PageSpec};
use super::{Theme, Viewer};
use crate::artifacts::state::ArtifactState;
use crate::browser::{hosts, place, snapshot_data_url, Rect};

type Shared<'a> = State<'a, Arc<ArtifactState>>;

const GONE: &str = "This artifact page is no longer open.";

/// The person's page `label`, if the calling window hosts it.
fn person_page(
    app: &AppHandle,
    state: &ArtifactState,
    window: &Window,
    label: &str,
) -> Result<tauri::Webview, String> {
    let page = state.pages.page(label).ok_or(GONE)?;
    if page.viewer != Viewer::Person {
        return Err(GONE.to_owned());
    }
    let webview = app.get_webview(label).ok_or(GONE)?;
    if !hosts(window, &webview) {
        return Err("This artifact page is in another window.".to_owned());
    }
    Ok(webview)
}

/// Show the view behind `token` in a new page over `rect` of the calling window. Returns the
/// page's label, which every other page command takes.
#[tauri::command]
pub(crate) fn artifact_page_open(
    app: AppHandle,
    window: Window,
    state: Shared<'_>,
    token: String,
    rect: Rect,
) -> Result<String, String> {
    let rect = crate::browser::logical_page_rect(&app, &window, rect);
    let session = state.pages.sessions.get(&token).ok_or_else(|| {
        tracing::warn!(target: "artifact-page", code = "view_unavailable", "artifact page open failed");
        "This artifact is no longer open. Reload it, then try again."
    })?;
    let (label, key) = state
        .pages
        .reserve(session.clone(), Viewer::Person)
        .inspect_err(|_| tracing::warn!(target: "artifact-page", code = "page_capacity", "artifact page open failed"))?;
    let opened = page_url(&key, &session.entry).and_then(|url| {
        let spec = PageSpec {
            label: &label,
            key: &key,
            viewer: Viewer::Person,
            url,
        };
        let position = LogicalPosition::new(rect.x, rect.y).into();
        let size = LogicalSize::new(rect.width, rect.height).into();
        webview::open(&app, &window, spec, position, size)
    });
    match opened {
        Ok(_) => Ok(label),
        Err(error) => {
            tracing::warn!(target: "artifact-page", code = "page_create_failed", "artifact page open failed");
            state.pages.forget(&label);
            Err(error)
        }
    }
}

/// Show another view of the same artifact in page `label`: a new version, or a restored one.
#[tauri::command]
pub(crate) fn artifact_page_load(
    app: AppHandle,
    window: Window,
    state: Shared<'_>,
    label: String,
    token: String,
) -> Result<(), String> {
    let webview = person_page(&app, &state, &window, &label)?;
    let session = state.pages.sessions.get(&token).ok_or_else(|| {
        tracing::warn!(target: "artifact-page", code = "view_unavailable", "artifact page load failed");
        "This artifact is no longer open. Reload it, then try again."
    })?;
    let entry = session.entry.clone();
    state.pages.show_view(&label, session)?;
    let key = state.pages.page(&label).ok_or(GONE)?.key;
    webview
        .navigate(page_url(&key, &entry)?)
        .map_err(|error| error.to_string())
}

/// Run the page again from its files: a fresh document, with its web storage kept.
#[tauri::command]
pub(crate) fn artifact_page_reload(
    app: AppHandle,
    window: Window,
    state: Shared<'_>,
    label: String,
) -> Result<(), String> {
    person_page(&app, &state, &window, &label)
        .inspect_err(|_| tracing::warn!(target: "artifact-page", code = "page_unavailable", "artifact page reload failed"))?
        .reload()
        .map_err(|error| error.to_string())
        .inspect_err(|_| tracing::warn!(target: "artifact-page", code = "page_reload_failed", "artifact page reload failed"))
}

/// Keep page `label` exactly over the Console's placeholder for it.
#[tauri::command]
pub(crate) fn artifact_page_set_bounds(
    app: AppHandle,
    window: Window,
    state: Shared<'_>,
    label: String,
    rect: Rect,
) -> Result<(), String> {
    let page = person_page(&app, &state, &window, &label)?;
    place(
        &page,
        crate::browser::logical_page_rect(&app, &window, rect),
    )
}

/// Step the native page aside while app UI covers it, and bring it back after.
#[tauri::command]
pub(crate) fn artifact_page_set_frozen(
    app: AppHandle,
    window: Window,
    state: Shared<'_>,
    label: String,
    frozen: bool,
) -> Result<(), String> {
    let webview = person_page(&app, &state, &window, &label)?;
    if frozen {
        webview.hide()
    } else {
        webview.show()
    }
    .map_err(|error| error.to_string())
}

/// A still image of page `label`, shown in its place while it is frozen.
#[tauri::command]
pub(crate) async fn artifact_page_snapshot(
    app: AppHandle,
    window: Window,
    state: Shared<'_>,
    label: String,
) -> Result<String, String> {
    let webview = person_page(&app, &state, &window, &label)?;
    snapshot_data_url(&webview).await
}

#[tauri::command]
pub(crate) fn artifact_page_print(
    app: AppHandle,
    window: Window,
    state: Shared<'_>,
    label: String,
) -> Result<(), String> {
    person_page(&app, &state, &window, &label)?
        .print()
        .map_err(|error| error.to_string())
}

/// Close page `label`. Idempotent: releasing a page that is already gone succeeds.
#[tauri::command]
pub(crate) fn artifact_page_release(
    app: AppHandle,
    window: Window,
    state: Shared<'_>,
    label: String,
) -> Result<(), String> {
    if !state
        .pages
        .page(&label)
        .is_some_and(|page| page.viewer == Viewer::Person)
    {
        return Ok(());
    }
    if let Some(webview) = app.get_webview(&label) {
        if !hosts(&window, &webview) {
            return Ok(());
        }
        webview::close(&webview);
    }
    state.pages.forget(&label);
    Ok(())
}

/// Follow the Console theme in every artifact page, live, and in every page served after.
#[tauri::command]
pub(crate) fn artifact_pages_set_theme(
    app: AppHandle,
    state: Shared<'_>,
    theme: String,
) -> Result<(), String> {
    let theme = Theme::parse(&theme).ok_or("Unknown theme.")?;
    state.pages.set_theme(theme);
    for label in state.pages.all_labels() {
        if let Some(webview) = app.get_webview(&label) {
            webview::apply_theme(&webview, theme);
        }
    }
    Ok(())
}

/// Close every page the person had. Called when the Console UI loads, since a fresh UI owns
/// none of them. Agent pages are not the Console's and stay with their inspector.
pub(crate) fn release_person_pages(app: &AppHandle) {
    let Some(state) = app.try_state::<Arc<ArtifactState>>() else {
        return;
    };
    state.pages.forget_where(|label| {
        if let Some(webview) = app.get_webview(label) {
            webview::close(&webview);
        }
        true
    });
}

/// Close every person page `window_label` hosts, and forget any page whose webview is already gone.
pub(crate) fn release_window_pages(app: &AppHandle, window_label: &str) {
    let Some(state) = app.try_state::<Arc<ArtifactState>>() else {
        return;
    };
    state
        .pages
        .forget_where(|label| match app.get_webview(label) {
            Some(webview) if webview.window().label() == window_label => {
                webview::close(&webview);
                true
            }
            Some(_) => false,
            None => true,
        });
}

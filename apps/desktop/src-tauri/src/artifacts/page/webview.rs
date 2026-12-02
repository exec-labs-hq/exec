//! Building, pointing, and closing one artifact page webview.
//!
//! Every hook here runs on WebKit's callback thread. Each does a bounded amount of in-memory
//! work and never blocks; anything slower is handed to the Console as an event.
use std::collections::VecDeque;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Manager, Position, Size, Url, WebviewUrl, Window, Wry};

use super::{Theme, Viewer, SCHEME};
use crate::artifacts::events::emit_page_download;
use crate::artifacts::state::ArtifactState;

/// Records page errors for `artifact_inspect`. See the file for what it keeps.
const DIAGNOSTICS_JS: &str = include_str!("diagnostics.js");
/// A page may start at most one download per interval, so it cannot flood the Downloads folder.
const DOWNLOAD_INTERVAL: Duration = Duration::from_secs(1);
/// Downloads awaiting their finish event, per page. More than this in flight is a runaway page.
const MAX_PENDING_DOWNLOADS: usize = 8;

/// Path characters that need no escaping inside a URL path segment.
const URL_PATH: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'/')
    .remove(b'-')
    .remove(b'_')
    .remove(b'.');

/// Where a page navigation may go.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Navigation {
    /// Within the page's own origin: its own files.
    Stay,
    /// Anything else, including Exec's own UI and other artifacts.
    Refuse,
}

pub(super) fn navigation(url: &Url, key: &str) -> Navigation {
    match url.scheme() {
        SCHEME if url.host_str() == Some(key) => Navigation::Stay,
        _ => Navigation::Refuse,
    }
}

/// The address of `entry` inside the page whose origin key is `key`.
pub(super) fn page_url(key: &str, entry: &str) -> Result<Url, String> {
    Url::parse(&format!(
        "{SCHEME}://{key}/{}",
        utf8_percent_encode(entry, URL_PATH)
    ))
    .map_err(|_| "This artifact's page address is not valid.".to_owned())
}

#[derive(Default)]
struct Downloads {
    last: Option<Instant>,
    pending: VecDeque<(Url, String)>,
}

impl Downloads {
    fn request(&mut self, now: Instant, viewer: Viewer, url: Url, name: String) -> bool {
        let too_soon = self
            .last
            .is_some_and(|last| now.duration_since(last) < DOWNLOAD_INTERVAL);
        // macOS finishes identify only the URL, so a second pending copy is ambiguous.
        if viewer == Viewer::Agent
            || too_soon
            || self.pending.len() >= MAX_PENDING_DOWNLOADS
            || self.pending.iter().any(|(pending, _)| *pending == url)
        {
            return false;
        }
        self.last = Some(now);
        self.pending.push_back((url, name));
        true
    }
}

/// Saves a person's downloads to the Downloads folder (WebKit picks a free name there) and
/// reports each one. An agent's page saves nothing.
fn on_download(
    app: AppHandle,
    label: String,
    viewer: Viewer,
) -> impl Fn(tauri::Webview, DownloadEvent<'_>) -> bool + Send + Sync + 'static {
    let downloads = Mutex::new(Downloads::default());
    move |_webview, event| {
        let mut downloads = downloads.lock().unwrap_or_else(PoisonError::into_inner);
        match event {
            DownloadEvent::Requested { url, destination } => {
                let name = destination
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default();
                downloads.request(Instant::now(), viewer, url, name)
            }
            DownloadEvent::Finished { url, success, .. } => {
                // macOS reports no path on finish, so the name comes from the request.
                let found = downloads.pending.iter().position(|(sent, _)| *sent == url);
                if let Some((_, name)) = found.and_then(|at| downloads.pending.remove(at)) {
                    emit_page_download(&app, &label, &name, success);
                }
                true
            }
            _ => true,
        }
    }
}

/// One page to create: its label, origin key, viewer, and first address.
pub(super) struct PageSpec<'a> {
    pub(super) label: &'a str,
    pub(super) key: &'a str,
    pub(super) viewer: Viewer,
    pub(super) url: Url,
}

/// Create the page `spec` describes in `window`. Main thread only: WebKit builds views there.
#[cfg(target_os = "macos")]
pub(super) fn open(
    app: &AppHandle,
    window: &Window,
    spec: PageSpec<'_>,
    position: Position,
    size: Size,
) -> Result<tauri::Webview, String> {
    let PageSpec {
        label,
        key,
        viewer,
        url,
    } = spec;
    let configuration = super::scheme_mac::page_configuration(app, label)
        .ok_or_else(|| "Artifacts can only be opened from the main thread.".to_owned())?;
    let nav_key = key.to_owned();
    let (load_app, load_label) = (app.clone(), label.to_owned());
    let builder = WebviewBuilder::<Wry>::new(label, WebviewUrl::External(url))
        .with_webview_configuration(configuration)
        .initialization_script(DIAGNOSTICS_JS)
        // Right-click > Inspect Element, for the person and for debugging a page.
        .devtools(cfg!(any(debug_assertions, feature = "isolated-release-qa")))
        .on_navigation(move |url| navigation(url, &nav_key) == Navigation::Stay)
        // Only the isolated trusted-click channel can open an external link.
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(on_download(app.clone(), label.to_owned(), viewer))
        .on_page_load(move |_, payload| {
            if let Some(state) = load_app.try_state::<Arc<ArtifactState>>() {
                let loaded = matches!(payload.event(), PageLoadEvent::Finished);
                state.pages.set_loaded(&load_label, loaded);
            }
        });
    let webview = window
        .add_child(builder, position, size)
        .map_err(|error| error.to_string())?;
    // A docked inspector would cover the whole Exec window; keep it in its own window.
    crate::browser::keep_detached(&webview);
    Ok(webview)
}

#[cfg(not(target_os = "macos"))]
pub(super) fn open(
    _app: &AppHandle,
    _window: &Window,
    _spec: PageSpec<'_>,
    _position: Position,
    _size: Size,
) -> Result<tauri::Webview, String> {
    Err("Artifacts are available on macOS.".to_owned())
}

/// Apply `theme` to a live page without reloading it. Built only from a fixed value.
pub(super) fn apply_theme(webview: &tauri::Webview, theme: Theme) {
    let script = format!(
        "(function(t){{document.documentElement.setAttribute('data-exec-theme',t);\
         window.dispatchEvent(new CustomEvent('exec:theme',{{detail:{{theme:t}}}}));}})('{}')",
        theme.as_str()
    );
    let _ = webview.eval(script);
}

/// Hide, then close. A page that fails to close is at least out of sight.
pub(super) fn close(webview: &tauri::Webview) {
    #[cfg(target_os = "macos")]
    super::links_mac::detach(webview);
    let _ = webview.hide();
    if webview.close().is_err() {
        tracing::warn!(target: "artifacts", "could not close an artifact page");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_stays_in_its_origin_and_refuses_external_navigation() {
        let key = "0123456789abcdef0123456789abcdef";
        let at = |raw: &str| navigation(&Url::parse(raw).unwrap(), key);
        assert_eq!(
            at(&format!("exec-page://{key}/index.html")),
            Navigation::Stay
        );
        assert_eq!(
            at(&format!("exec-page://{key}/pages/two.html#x")),
            Navigation::Stay
        );
        assert_eq!(at("https://example.com/a"), Navigation::Refuse);
        assert_eq!(at("http://localhost:3000"), Navigation::Refuse);
        for refused in [
            "exec-page://ffffffffffffffffffffffffffffffff/index.html",
            "tauri://localhost/",
            "file:///etc/passwd",
            "exec-artifact://t/index.html",
            "about:blank",
            "data:text/html,hi",
        ] {
            assert_eq!(at(refused), Navigation::Refuse, "{refused}");
        }
    }

    #[test]
    fn raw_external_navigation_is_refused_without_an_isolated_trusted_click() {
        assert_eq!(
            navigation(&Url::parse("https://example.com/private").unwrap(), "k"),
            Navigation::Refuse
        );
    }

    #[test]
    fn ninth_active_download_is_refused_without_losing_the_first_ticket() {
        let mut downloads = Downloads::default();
        let start = Instant::now();
        let url = |n| Url::parse(&format!("blob:exec-page://k/download-{n}")).unwrap();
        for n in 0..MAX_PENDING_DOWNLOADS {
            assert!(downloads.request(
                start + Duration::from_secs(n as u64),
                Viewer::Person,
                url(n),
                n.to_string()
            ));
        }
        assert!(!downloads.request(
            start + Duration::from_secs(9),
            Viewer::Person,
            url(9),
            "ninth".into()
        ));
        assert_eq!(downloads.pending.front().unwrap().1, "0");
        downloads.pending.pop_front();
        assert!(downloads.request(
            start + Duration::from_secs(10),
            Viewer::Person,
            url(10),
            "next".into()
        ));
    }

    #[test]
    fn the_same_url_is_refused_until_its_download_finishes() {
        let mut downloads = Downloads::default();
        let start = Instant::now();
        let url = Url::parse("blob:exec-page://k/download").unwrap();
        assert!(downloads.request(start, Viewer::Person, url.clone(), "first.csv".into()));
        assert!(!downloads.request(
            start + DOWNLOAD_INTERVAL,
            Viewer::Person,
            url.clone(),
            "second.csv".into()
        ));
        assert_eq!(downloads.pending.len(), 1);
        assert_eq!(downloads.pending.pop_front().unwrap().1, "first.csv");
        assert!(downloads.request(
            start + DOWNLOAD_INTERVAL * 2,
            Viewer::Person,
            url,
            "after-finish.csv".into()
        ));
    }

    #[test]
    fn entry_paths_are_escaped_into_the_page_origin() {
        let url = page_url("k", "pages/my report.html").unwrap();
        assert_eq!(url.as_str(), "exec-page://k/pages/my%20report.html");
    }
}

//! Answers one `exec-page://<key>/<path>` request from an artifact page.
//!
//! A page loads its own files by relative URL, so the host must be the page's own origin key
//! and every path is re-validated against the artifact on each request.
use percent_encoding::percent_decode_str;
use tauri::http::{header, Method, Request, Response, StatusCode};

use super::inject::inject_head;
use super::mime::{content_type, is_document};
use super::session::PageSession;
use super::Theme;
use crate::artifacts::files::{content_dir, read_bytes, validate_rel_path, MAX_FILE_BYTES};
use crate::artifacts::lock::with_lock;
use crate::artifacts::manifest::read_manifest;
use crate::artifacts::operations::source_dir;

/// The artifact is untrusted code: it may script itself and load its own files, nothing else.
/// It cannot reach the network, frame other pages, submit forms, or change its base URL.
const DOCUMENT_CSP: &str = concat!(
    "default-src 'none'; ",
    "script-src exec-page: 'unsafe-inline'; ",
    "style-src exec-page: 'unsafe-inline'; ",
    "img-src exec-page: data: blob:; ",
    "font-src exec-page: data:; ",
    "media-src exec-page: data: blob:; ",
    "connect-src exec-page:; ",
    "worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
);

/// Bytes one request may carry before it is refused unread: its URL, method, and headers.
pub(super) fn request_bytes(request: &Request<Vec<u8>>) -> usize {
    let uri = request.uri();
    let mut bytes = request
        .body()
        .len()
        .saturating_add(request.method().as_str().len())
        .saturating_add(uri.scheme_str().map_or(0, str::len))
        .saturating_add(uri.authority().map_or(0, |value| value.as_str().len()))
        .saturating_add(uri.path_and_query().map_or(0, |value| value.as_str().len()));
    for (name, value) in request.headers() {
        bytes = bytes
            .saturating_add(name.as_str().len())
            .saturating_add(value.as_bytes().len());
    }
    bytes
}

/// Serve `request` for the page whose origin key is `key` and which shows `session`.
pub(super) fn serve(
    session: &PageSession,
    key: &str,
    theme: Theme,
    request: &Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    match *request.method() {
        Method::GET => {}
        Method::OPTIONS => return with_cors(status(StatusCode::NO_CONTENT)),
        _ => return status(StatusCode::METHOD_NOT_ALLOWED),
    }
    // A page may only read its own origin, never another artifact's.
    if request.uri().host() != Some(key) {
        return status(StatusCode::NOT_FOUND);
    }
    let Ok(content) = content_dir(&session.grant(), session.root, &session.slug) else {
        return status(StatusCode::NOT_FOUND);
    };
    // The folder can be reused after discard. Check immutable identity under the same lock
    // as lifecycle operations, keeping that lock until the requested bytes have been read.
    with_lock(&content, || {
        let Ok(manifest) = read_manifest(&content) else {
            return status(StatusCode::NOT_FOUND);
        };
        if manifest.id != session.artifact_id {
            return status(StatusCode::NOT_FOUND);
        }
        serve_file(session, request.uri().path(), theme)
    })
}

fn serve_file(session: &PageSession, path: &str, theme: Theme) -> Response<Vec<u8>> {
    let Ok(decoded) = percent_decode_str(path).decode_utf8() else {
        return status(StatusCode::BAD_REQUEST);
    };
    let requested = decoded.trim_start_matches('/');
    let name = if requested.is_empty() {
        session.entry.as_str()
    } else {
        requested
    };
    // Hidden names, `artifact.json`, traversal and absolute paths are all refused here.
    let Ok(rel) = validate_rel_path(name) else {
        return status(StatusCode::NOT_FOUND);
    };
    let Ok(dir) = source_dir(
        &session.grant(),
        session.root,
        &session.slug,
        session.version_id.as_deref(),
    ) else {
        return status(StatusCode::NOT_FOUND);
    };
    let Ok(bytes) = read_bytes(&dir, &rel, MAX_FILE_BYTES) else {
        return status(StatusCode::NOT_FOUND);
    };
    let kind = content_type(&rel);
    if kind.starts_with("text/html") {
        let html = inject_head(&String::from_utf8_lossy(&bytes), &theme_tag(theme));
        return asset(kind, html.into_bytes());
    }
    asset(kind, bytes)
}

/// Sets the Exec theme before any artifact script or style runs. Built only from a fixed value.
fn theme_tag(theme: Theme) -> String {
    format!(
        "<script>document.documentElement.setAttribute('data-exec-theme','{}')</script>",
        theme.as_str()
    )
}

fn asset(kind: &'static str, body: Vec<u8>) -> Response<Vec<u8>> {
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, kind)
        .header(header::CONTENT_LENGTH, body.len())
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::REFERRER_POLICY, "no-referrer")
        .header("X-Content-Type-Options", "nosniff");
    if is_document(kind) {
        builder = builder.header("Content-Security-Policy", DOCUMENT_CSP);
    }
    with_cors(
        builder
            .body(body)
            .unwrap_or_else(|_| status(StatusCode::INTERNAL_SERVER_ERROR)),
    )
}

/// Module scripts and `fetch` are CORS requests. These headers keep a page's own files readable
/// however WebKit classifies a custom-scheme origin. Only the page's own webview has this scheme.
fn with_cors(mut response: Response<Vec<u8>>) -> Response<Vec<u8>> {
    let headers = response.headers_mut();
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        header::HeaderValue::from_static("*"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        header::HeaderValue::from_static("GET"),
    );
    headers.insert(
        "Cross-Origin-Resource-Policy",
        header::HeaderValue::from_static("cross-origin"),
    );
    response
}

pub(super) fn status(code: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(code)
        .header(header::CONTENT_LENGTH, 0)
        .body(Vec::new())
        .expect("a bare status response has no fallible parts")
}

#[cfg(test)]
#[path = "respond_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "respond_request_tests.rs"]
mod request_tests;

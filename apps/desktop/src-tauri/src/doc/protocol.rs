//! The `exec-doc://` scheme, which serves document bytes to the viewer.
//!
//! One rule governs this file: a request carries a capability id and nothing
//! else. There is no path parameter, no repository parameter, and no fallback
//! that reads from disk when a capability is missing. An unknown, released or
//! malformed capability is refused, so a bug elsewhere degrades into a failed
//! load rather than into arbitrary file access from the webview.

#[path = "protocol_cors.rs"]
mod cors;

use std::sync::Arc;

use tauri::http::{header, Request, Response, StatusCode};

use crate::doc::capability::{DocumentRegistry, ReadOutcome};

pub const SCHEME: &str = "exec-doc";

/// Sent when the file was rewritten underneath an open document.
///
/// Distinct from a refusal so the viewer can show "this file changed" rather
/// than a permission message for what is usually just someone pressing save in
/// another application. `409 Conflict` is the accurate reading of the situation:
/// the request is well formed and permitted, but it conflicts with the state of
/// the resource.
const STATUS_CHANGED: StatusCode = StatusCode::CONFLICT;

/// How much of a document one request may return.
///
/// The viewer asks for ranges, so this is a ceiling on a single response rather
/// than on the document. It bounds the memory one misbehaving request can make
/// the process allocate.
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;

/// Serves one range request.
///
/// Range support is what keeps a large document's memory flat: the viewer reads
/// the cross-reference table at the end, then only the pages a person actually
/// looks at, instead of the whole file.
pub fn handle(registry: &Arc<DocumentRegistry>, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    cors::handle(request, || read(registry, request))
}

fn read(registry: &Arc<DocumentRegistry>, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let Some(capability_id) = capability_id_of(request) else {
        return refuse(StatusCode::BAD_REQUEST);
    };
    let Some(size) = registry.size_of(&capability_id) else {
        // Unknown or already released. Never fall back to reading a path.
        return refuse(StatusCode::FORBIDDEN);
    };

    let requested = request
        .headers()
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| parse_range(value, size));

    match requested {
        Some((start, end)) => {
            // Clamped, not refused. A range larger than one response may carry is
            // answered with as much as will fit, which is what the status code
            // means and what a client that reads the `Content-Range` will handle.
            // Refusing would make a legal request fail; serving it whole would
            // let a single request decide how much memory this process uses.
            let length = ((end - start + 1) as usize).min(MAX_RESPONSE_BYTES);
            let bytes = match registry.read_range(&capability_id, start, length) {
                ReadOutcome::Bytes(bytes) => bytes,
                ReadOutcome::Changed => return refuse(STATUS_CHANGED),
                ReadOutcome::Denied => return refuse(StatusCode::FORBIDDEN),
            };
            let served_end = start + bytes.len().saturating_sub(1) as u64;
            let range = format!("bytes {start}-{served_end}/{size}");
            build(StatusCode::PARTIAL_CONTENT, bytes.len())
                .header(header::CONTENT_RANGE, range)
                .body(bytes)
                .unwrap_or_else(|_| refuse(StatusCode::INTERNAL_SERVER_ERROR))
        }
        None => {
            // No range header.
            //
            // The viewer always asks for ranges, so this path serves small whole
            // files and nothing else. A document too large to return in one
            // response is not refused outright: the first window of it is
            // returned as partial content, which tells a client that did not ask
            // for a range that ranges are how this document must be read.
            if size as usize > MAX_RESPONSE_BYTES {
                let bytes = match registry.read_range(&capability_id, 0, MAX_RESPONSE_BYTES) {
                    ReadOutcome::Bytes(bytes) => bytes,
                    ReadOutcome::Changed => return refuse(STATUS_CHANGED),
                    ReadOutcome::Denied => return refuse(StatusCode::FORBIDDEN),
                };
                let served_end = bytes.len().saturating_sub(1) as u64;
                let range = format!("bytes 0-{served_end}/{size}");
                return build(StatusCode::PARTIAL_CONTENT, bytes.len())
                    .header(header::CONTENT_RANGE, range)
                    .body(bytes)
                    .unwrap_or_else(|_| refuse(StatusCode::INTERNAL_SERVER_ERROR));
            }
            let bytes = match registry.read_range(&capability_id, 0, size as usize) {
                ReadOutcome::Bytes(bytes) => bytes,
                ReadOutcome::Changed => return refuse(STATUS_CHANGED),
                ReadOutcome::Denied => return refuse(StatusCode::FORBIDDEN),
            };
            build(StatusCode::OK, bytes.len())
                .body(bytes)
                .unwrap_or_else(|_| refuse(StatusCode::INTERNAL_SERVER_ERROR))
        }
    }
}

fn build(status: StatusCode, length: usize) -> tauri::http::response::Builder {
    Response::builder()
        .status(status)
        .header(header::CONTENT_LENGTH, length)
        .header(header::ACCEPT_RANGES, "bytes")
        // The viewer treats every document as untrusted data. These headers stop
        // a crafted file from being interpreted as anything but bytes.
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header("X-Content-Type-Options", "nosniff")
        .header(header::CACHE_CONTROL, "no-store")
}

fn refuse(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_LENGTH, 0)
        .body(Vec::new())
        .expect("a refusal has no fallible parts")
}

/// Extracts the capability id from either host or path position.
///
/// Platforms disagree about where a custom scheme's first segment lands:
/// `exec-doc://<id>` parses as a host on macOS and Linux, while the Windows
/// implementation rewrites it into a path. Accepting both is what makes one
/// front-end URL work everywhere.
fn capability_id_of(request: &Request<Vec<u8>>) -> Option<String> {
    let uri = request.uri();
    let candidate = uri
        .host()
        .map(|value| value.to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| uri.path().trim_matches('/').to_string());

    // Capability ids are hex. Rejecting anything else means no separator,
    // traversal sequence, or encoded byte ever reaches the registry lookup.
    let valid = !candidate.is_empty()
        && candidate.len() <= 64
        && candidate.bytes().all(|byte| byte.is_ascii_hexdigit());
    valid.then_some(candidate)
}

/// Parses a single `bytes=` range, clamped to the document.
///
/// Only one range is supported. Multi-range responses require multipart
/// encoding that no PDF or image reader asks for, so the honest answer is to
/// ignore the header and serve from the first offset.
fn parse_range(value: &str, size: u64) -> Option<(u64, u64)> {
    let spec = value.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (start, end) = spec.split_once('-')?;

    let (start, end) = if start.is_empty() {
        // `bytes=-500` means the final 500 bytes, which is how a PDF reader
        // finds the cross-reference table.
        let count: u64 = end.parse().ok()?;
        if count == 0 || size == 0 {
            return None;
        }
        (size.saturating_sub(count), size - 1)
    } else {
        let start: u64 = start.parse().ok()?;
        let end = if end.is_empty() {
            size.saturating_sub(1)
        } else {
            end.parse::<u64>().ok()?.min(size.saturating_sub(1))
        };
        (start, end)
    };

    (start <= end && start < size).then(|| {
        let capped_end = end.min(start + MAX_RESPONSE_BYTES as u64 - 1);
        (start, capped_end)
    })
}

#[cfg(test)]
#[path = "protocol_fetch_tests.rs"]
mod fetch_tests;

#[cfg(test)]
mod tests {
    use super::*;

    /// Ranges are the reason large documents stay flat in memory, and the
    /// suffix form is how every PDF reader starts. Getting these wrong produces
    /// documents that fail to open for reasons that look random.
    #[test]
    fn ranges_parse_and_clamp() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some((0, 99)));
        // Open-ended runs to the last byte.
        assert_eq!(parse_range("bytes=500-", 1000), Some((500, 999)));
        // Suffix form: the final 100 bytes.
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        // Beyond the end is clamped, not an error.
        assert_eq!(parse_range("bytes=0-99999", 1000), Some((0, 999)));
        // Nonsense is refused rather than guessed at.
        assert_eq!(parse_range("bytes=900-100", 1000), None);
        assert_eq!(parse_range("bytes=2000-3000", 1000), None);
        assert_eq!(parse_range("chunks=0-99", 1000), None);
        // One request cannot be made to allocate without bound.
        let (start, end) = parse_range("bytes=0-", 1024 * 1024 * 1024).expect("range");
        assert_eq!(end - start + 1, MAX_RESPONSE_BYTES as u64);
    }

    /// The capability id is the only input this scheme accepts, so it is the
    /// only place a traversal or injection could be attempted.
    #[test]
    fn only_hex_capability_ids_are_accepted() {
        // A URI the http crate cannot even parse never reaches this code, so the
        // interesting cases are the ones that parse and must still be refused.
        let id = |uri: &str| {
            Request::builder()
                .uri(uri)
                .body(Vec::new())
                .ok()
                .and_then(|request| capability_id_of(&request))
        };
        assert_eq!(id("exec-doc://abc123def456"), Some("abc123def456".into()));
        // Anything that is not pure hex cannot reach the registry lookup, so no
        // separator or encoded byte is ever consulted as an id.
        assert_eq!(id("exec-doc://localhost/abc123"), None);
        assert_eq!(id("exec-doc://etc-passwd"), None);
        assert_eq!(id("exec-doc:///"), None);

        // A traversal appended to a real id is not refused, it is *ignored*: the
        // id is taken from the authority and the path is never read. The lookup
        // then fails on its own, because ids are unguessable.
        assert_eq!(
            id("exec-doc://abc123/../../etc/passwd"),
            Some("abc123".into())
        );
    }
}

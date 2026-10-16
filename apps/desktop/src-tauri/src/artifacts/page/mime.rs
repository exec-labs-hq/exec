//! Content types for files served to an artifact page.
use std::path::Path;

/// Content type for `path`, chosen by extension only. Text types carry a charset.
pub(super) fn content_type(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase);
    match ext.as_deref() {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("json" | "map") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("txt" | "md") => "text/plain; charset=utf-8",
        Some("csv") => "text/csv; charset=utf-8",
        Some("xml") => "application/xml; charset=utf-8",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        _ => "application/octet-stream",
    }
}

/// Documents run scripts, so they get a restrictive policy; plain assets do not need one.
pub(super) fn is_document(content_type: &str) -> bool {
    content_type.starts_with("text/html")
        || content_type.starts_with("image/svg+xml")
        || content_type.starts_with("application/xml")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_known_extensions_case_insensitively_and_defaults_to_binary() {
        assert_eq!(
            content_type(Path::new("a/B.JS")),
            "text/javascript; charset=utf-8"
        );
        assert_eq!(content_type(Path::new("x.webp")), "image/webp");
        assert_eq!(content_type(Path::new("noext")), "application/octet-stream");
        assert!(is_document(content_type(Path::new("i.html"))));
        assert!(is_document(content_type(Path::new("i.svg"))));
        assert!(!is_document(content_type(Path::new("a.css"))));
    }
}

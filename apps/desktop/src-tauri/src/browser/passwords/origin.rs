//! The site a saved password belongs to.
//!
//! A password is bound to one exact origin (scheme, host, port), never to a
//! parent domain, and only secure origins qualify: `https`, or plain `http` on
//! this machine for local development. That is the rule every save, fill, and
//! import goes through.

use tauri::Url;

/// The origin of `url`, if a password may be saved or filled there.
pub(crate) fn password_origin(url: &str) -> Option<String> {
    let url = Url::parse(url).ok()?;
    origin_from_parts(url.scheme(), url.host_str()?, url.port())
}

/// Build the origin from WebKit's security-origin parts. Port `None` (or 0,
/// WebKit's "default") means the scheme's default port.
pub(crate) fn origin_from_parts(scheme: &str, host: &str, port: Option<u16>) -> Option<String> {
    let scheme = scheme.to_ascii_lowercase();
    let host = host.trim().to_ascii_lowercase();
    if host.is_empty() || !eligible(&scheme, &host) {
        return None;
    }
    let default_port = if scheme == "https" { 443 } else { 80 };
    Some(match port {
        Some(port) if port != 0 && port != default_port => format!("{scheme}://{host}:{port}"),
        _ => format!("{scheme}://{host}"),
    })
}

fn eligible(scheme: &str, host: &str) -> bool {
    match scheme {
        "https" => true,
        "http" => matches!(host, "localhost" | "127.0.0.1" | "[::1]" | "::1"),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secure_sites_map_to_their_exact_origin() {
        assert_eq!(
            password_origin("https://Accounts.Google.com/signin?x=1").as_deref(),
            Some("https://accounts.google.com")
        );
        assert_eq!(
            password_origin("https://a.com:443/").as_deref(),
            Some("https://a.com")
        );
        assert_eq!(
            password_origin("https://a.com:8443/").as_deref(),
            Some("https://a.com:8443")
        );
        assert_eq!(
            password_origin("http://localhost:3000/login").as_deref(),
            Some("http://localhost:3000")
        );
    }

    #[test]
    fn insecure_and_non_web_origins_never_qualify() {
        assert_eq!(password_origin("http://example.com/login"), None);
        assert_eq!(password_origin("about:blank"), None);
        assert_eq!(password_origin("file:///tmp/a.html"), None);
        assert_eq!(password_origin("android://hash@com.app/"), None);
        assert_eq!(password_origin("garbage"), None);
    }

    #[test]
    fn webkit_parts_use_the_same_rule() {
        assert_eq!(
            origin_from_parts("https", "a.com", Some(0)).as_deref(),
            Some("https://a.com")
        );
        assert_eq!(
            origin_from_parts("https", "a.com", Some(444)).as_deref(),
            Some("https://a.com:444")
        );
        assert_eq!(origin_from_parts("http", "a.com", None), None);
        assert_eq!(origin_from_parts("https", "", None), None);
    }
}

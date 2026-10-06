//! Only provider session revocation may run with the transient logout credential.
pub(super) fn allowed(method: &reqwest::Method, url: &reqwest::Url) -> bool {
    let parts: Vec<_> = url.path().split('/').collect();
    let id = |value: &str| {
        !value.is_empty()
            && value.len() <= 256
            && value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
    };
    match parts.as_slice() {
        ["", "v1", "client"] => method == reqwest::Method::DELETE,
        ["", "v1", "client", client, "sessions"] => method == reqwest::Method::DELETE && id(client),
        ["", "v1", "client", "sessions", session, "remove"] => {
            method == reqwest::Method::POST && id(session)
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn logout_exemption_accepts_only_exact_revocation_routes() {
        for (method, path, expected) in [
            ("DELETE", "/v1/client", true),
            ("DELETE", "/v1/client/client_123/sessions", true),
            ("POST", "/v1/client/sessions/sess_123/remove", true),
            ("GET", "/v1/client", false),
            ("POST", "/v1/client/sessions/sess_123/tokens", false),
            ("DELETE", "/v1/client/client_123/sessions/", false),
        ] {
            let url = reqwest::Url::parse(&format!("https://clerk.example{path}")).unwrap();
            assert_eq!(
                allowed(
                    &reqwest::Method::from_bytes(method.as_bytes()).unwrap(),
                    &url
                ),
                expected
            );
        }
    }
}

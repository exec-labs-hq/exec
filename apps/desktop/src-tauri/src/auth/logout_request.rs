//! Only provider session revocation may run with the transient logout credential.
pub(super) fn allowed(method: &reqwest::Method, url: &reqwest::Url) -> bool {
    // Clerk presents DELETE to its request hook, then sends POST with this override.
    let mut overrides = url.query_pairs().filter(|(key, _)| key == "_method");
    let override_method = overrides.next().map(|(_, value)| value);
    if overrides.next().is_some() {
        return false;
    }
    let delete = (method == reqwest::Method::DELETE && override_method.is_none())
        || (method == reqwest::Method::POST && override_method.as_deref() == Some("DELETE"));
    let post = method == reqwest::Method::POST && override_method.is_none();
    let parts: Vec<_> = url.path().split('/').collect();
    let id = |value: &str| {
        !value.is_empty()
            && value.len() <= 256
            && value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
    };
    match parts.as_slice() {
        ["", "v1", "client"] | ["", "v1", "client", "sessions"] => delete,
        ["", "v1", "client", client, "sessions"] => delete && id(client),
        ["", "v1", "client", "sessions", session, "remove"] => post && id(session),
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
            ("DELETE", "/v1/client/sessions", true),
            ("POST", "/v1/client/sessions?_method=DELETE", true),
            ("POST", "/v1/client/sessions?_method=PATCH", false),
            (
                "POST",
                "/v1/client/sessions?_method=DELETE&_method=PATCH",
                false,
            ),
            ("DELETE", "/v1/client/client_123/sessions", true),
            ("POST", "/v1/client/sessions/sess_123/remove", true),
            ("GET", "/v1/client", false),
            ("GET", "/v1/client/sessions", false),
            ("DELETE", "/v1/client/sessions/", false),
            ("POST", "/v1/client/sessions/sess_123/tokens", false),
            (
                "POST",
                "/v1/client/sessions/sess_123/tokens?_method=DELETE",
                false,
            ),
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

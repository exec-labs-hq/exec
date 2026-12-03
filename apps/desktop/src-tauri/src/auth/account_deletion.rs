//! Identify a completed Clerk self-deletion without treating sign-out as deletion.

use reqwest::{Method, Url};
use serde::Deserialize;

pub(super) fn is_self_delete(method: &Method, url: &Url) -> bool {
    if url.path() != "/v1/me" {
        return false;
    }
    let mut overrides = url.query_pairs().filter(|(key, _)| key == "_method");
    let override_method = overrides.next().map(|(_, value)| value);
    overrides.next().is_none()
        && ((*method == Method::DELETE && override_method.is_none())
            || (*method == Method::POST && override_method.as_deref() == Some("DELETE")))
}

#[derive(Deserialize)]
struct DeletionResponse {
    response: DeletedAccount,
}

#[derive(Deserialize)]
struct DeletedAccount {
    id: String,
    deleted: bool,
}

pub(super) fn confirms_account(status: u16, body: &str, expected: &str) -> bool {
    status == 200
        && serde_json::from_str::<DeletionResponse>(body)
            .is_ok_and(|result| result.response.deleted && result.response.id == expected)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_exact_self_deletion_route_can_trigger_local_purge() {
        for (method, path, expected) in [
            (Method::DELETE, "/v1/me", true),
            (Method::POST, "/v1/me?_method=DELETE", true),
            (Method::DELETE, "/v1/client/sessions", false),
            (Method::DELETE, "/v1/me/profile_image", false),
            (Method::DELETE, "/v1/me?_method=PATCH", false),
            (Method::POST, "/v1/me?_method=DELETE&_method=PATCH", false),
        ] {
            let url = Url::parse(&format!("https://clerk.example{path}")).unwrap();
            assert_eq!(is_self_delete(&method, &url), expected);
        }
    }

    #[test]
    fn provider_confirmation_requires_the_verified_account_and_deleted_marker() {
        let confirmed = r#"{"response":{"id":"old","deleted":true}}"#;
        assert!(confirms_account(200, confirmed, "old"));
        assert!(!confirms_account(200, confirmed, "new"));
        assert!(!confirms_account(403, confirmed, "old"));
        assert!(!confirms_account(
            200,
            r#"{"response":{"id":"old","deleted":false}}"#,
            "old"
        ));
    }
}

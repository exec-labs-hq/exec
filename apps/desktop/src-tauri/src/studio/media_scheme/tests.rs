//! Mechanical guard conformance. No Wry or account authority is fabricated.
use super::*;
use std::path::PathBuf;
use std::sync::atomic::Ordering;

const HASH: &str = "0123456789abcdef0123456789abcdef01234567";
fn request(uri: &str, method: &str) -> Request<Vec<u8>> {
    Request::builder()
        .uri(uri)
        .method(method)
        .body(Vec::new())
        .unwrap()
}

#[test]
fn exact_console_get_accepts_both_existing_media_uri_aliases() {
    for uri in [
        format!("exec-studio://cp_a/{HASH}.png"),
        format!("http://exec-studio.localhost/cp_a/{HASH}.png"),
    ] {
        assert_eq!(
            request_reference("console", &request(&uri, "GET")).unwrap(),
            ("cp_a".into(), HASH.into(), "png".into())
        );
    }
}

#[test]
fn wrong_webview_and_method_are_refused_in_existing_order() {
    let uri = format!("exec-studio://cp_a/{HASH}.png");
    for label in ["auth", "terminal", ""] {
        assert_eq!(
            request_reference(label, &request(&uri, "GET")),
            Err(StatusCode::FORBIDDEN)
        );
        assert_eq!(
            request_reference(label, &request(&uri, "POST")),
            Err(StatusCode::FORBIDDEN)
        );
    }
    for method in ["POST", "HEAD", "PUT", "DELETE"] {
        assert_eq!(
            request_reference("console", &request(&uri, method)),
            Err(StatusCode::METHOD_NOT_ALLOWED)
        );
    }
}

#[test]
fn malformed_project_hash_extension_and_escape_have_no_media_reference() {
    for uri in [
        format!("exec-studio://other/{HASH}.png"),
        format!("exec-studio://cp_/{HASH}.png"),
        "exec-studio://cp_a/short.png".into(),
        format!("exec-studio://cp_a/{}.png", "A".repeat(40)),
        format!("exec-studio://cp_a/{HASH}.svg"),
        format!("exec-studio://cp_a/{HASH}.PNG"),
        format!("exec-studio://cp_a/../{HASH}.png"),
        format!("exec-studio://cp_a/%2e%2e/{HASH}.png"),
        format!("exec-studio://cp_a/{HASH}.png/extra"),
        format!("http://exec-studio.localhost/../{HASH}.png"),
    ] {
        assert_eq!(
            request_reference("console", &request(&uri, "GET")),
            Err(StatusCode::FORBIDDEN),
            "{uri}"
        );
    }
}

#[test]
fn exact_current_project_arc_and_captured_generation_are_accepted() {
    let project = crate::studio::test_project::project(PathBuf::from("/unused"), 1);
    assert!(require_current_project(&project, 1, Ok(project.clone())).is_ok());
}

#[test]
fn missing_project_refusal_is_propagated_without_authorizing_bytes() {
    let project = crate::studio::test_project::project(PathBuf::from("/unused"), 1);
    let refused = ServiceError::new("not_found", "Open this canvas again to continue.", false);
    assert_eq!(
        require_current_project(&project, 1, Err(refused))
            .unwrap_err()
            .code,
        "not_found"
    );
}

#[test]
fn same_id_replacement_cannot_publish_the_old_projects_bytes() {
    let admitted = crate::studio::test_project::project(PathBuf::from("/unused"), 1);
    let current = crate::studio::test_project::project(PathBuf::from("/unused"), 1);
    assert_eq!(admitted.id, current.id);
    assert!(require_current_project(&admitted, 1, Ok(current)).is_err());
}

#[test]
fn host_generation_change_cannot_publish_bytes_after_io() {
    let project = crate::studio::test_project::project(PathBuf::from("/unused"), 1);
    project.generation.store(2, Ordering::Release);
    assert!(require_current_project(&project, 1, Ok(project.clone())).is_err());
}

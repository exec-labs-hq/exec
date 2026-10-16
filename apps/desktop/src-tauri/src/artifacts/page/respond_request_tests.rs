use super::tests::get;
use super::*;
use crate::artifacts::files::Root;
use crate::artifacts::operations::{create_artifact, write_artifact_files};
use crate::artifacts::operations_write::EditRequest;
use crate::artifacts::page::origin_key;

#[test]
fn a_page_cannot_read_a_replacement_artifact_at_the_same_slug() {
    use crate::artifacts::operations::discard_draft;

    let (_, grant) = crate::artifacts::test_support::grant("frame-replacement");
    let first = create_artifact(&grant, Root::Drafts, "Private").unwrap();
    let files = crate::artifacts::test_support::files(&[("index.html", "old artifact")]);
    write_artifact_files(
        &grant,
        Root::Drafts,
        &first.slug,
        &EditRequest {
            writes: &files,
            deletes: &[],
            summary: None,
            title: None,
        },
    )
    .unwrap();
    let session = PageSession::new(
        &grant,
        Root::Drafts,
        &first.artifact_id,
        &first.slug,
        None,
        "index.html",
    );
    let key = origin_key(&grant.worktree, &first.artifact_id);
    discard_draft(&grant, &first.slug).unwrap();
    let replacement = create_artifact(&grant, Root::Drafts, "Private").unwrap();
    assert_eq!(first.slug, replacement.slug);
    assert_ne!(first.artifact_id, replacement.artifact_id);
    let files = crate::artifacts::test_support::files(&[("index.html", "replacement secret")]);
    write_artifact_files(
        &grant,
        Root::Drafts,
        &replacement.slug,
        &EditRequest {
            writes: &files,
            deletes: &[],
            summary: None,
            title: None,
        },
    )
    .unwrap();
    let url = |key: &str| format!("exec-page://{key}/index.html");
    assert_eq!(
        get(&session, &key, &url(&key)).status(),
        StatusCode::NOT_FOUND
    );
    let replacement_session = PageSession::new(
        &grant,
        Root::Drafts,
        &replacement.artifact_id,
        &replacement.slug,
        None,
        "index.html",
    );
    let replacement_key = origin_key(&grant.worktree, &replacement.artifact_id);
    assert_ne!(replacement_key, key);
    assert_eq!(
        get(
            &replacement_session,
            &replacement_key,
            &url(&replacement_key)
        )
        .status(),
        StatusCode::OK
    );
}

#[test]
fn request_byte_limit_includes_the_uri_and_query() {
    let query = "x".repeat(super::super::reads::MAX_REQUEST_BYTES);
    let request = Request::builder()
        .uri(format!(
            "exec-page://{}/index.html?data={query}",
            "a".repeat(32)
        ))
        .body(Vec::new())
        .unwrap();
    assert!(request_bytes(&request) > super::super::reads::MAX_REQUEST_BYTES);
}

#[test]
fn request_byte_limit_includes_headers() {
    let header = "x".repeat(super::super::reads::MAX_REQUEST_BYTES);
    let request = Request::builder()
        .uri(format!("exec-page://{}/index.html", "a".repeat(32)))
        .header("x-artifact-input", header)
        .body(Vec::new())
        .unwrap();
    assert!(request_bytes(&request) > super::super::reads::MAX_REQUEST_BYTES);
}

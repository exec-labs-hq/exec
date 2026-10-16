use tauri::http::{Method, Request, StatusCode};

use super::*;
use crate::artifacts::files::{ArtifactGrant, Root};
use crate::artifacts::operations::{create_artifact, write_artifact_files};
use crate::artifacts::operations_write::EditRequest;
use crate::artifacts::page::origin_key;

/// A saved artifact with a page, plus the session and origin key a page showing it would hold.
fn fixture() -> (PageSession, String, ArtifactGrant) {
    let (_, grant) = crate::artifacts::test_support::grant("frame");
    let created = create_artifact(&grant, Root::Saved, "Dash").unwrap();
    let files = crate::artifacts::test_support::files(&[
        (
            "index.html",
            "<html><head><link rel=\"stylesheet\" href=\"styles/app.css\"></head><body><script>var a='</script>';</script></body></html>",
        ),
        ("styles/app.css", "body{margin:0}"),
        ("data/my file.json", "{\"n\":1}"),
    ]);
    write_artifact_files(
        &grant,
        Root::Saved,
        &created.slug,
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
        Root::Saved,
        &created.artifact_id,
        &created.slug,
        None,
        "index.html",
    );
    let key = origin_key(&grant.worktree, &created.artifact_id);
    (session, key, grant)
}

pub(super) fn get_themed(
    session: &PageSession,
    key: &str,
    theme: Theme,
    uri: &str,
) -> tauri::http::Response<Vec<u8>> {
    serve(
        session,
        key,
        theme,
        &Request::builder()
            .method(Method::GET)
            .uri(uri)
            .body(Vec::new())
            .unwrap(),
    )
}

pub(super) fn get(session: &PageSession, key: &str, uri: &str) -> tauri::http::Response<Vec<u8>> {
    get_themed(session, key, Theme::Dark, uri)
}

fn body(response: &tauri::http::Response<Vec<u8>>) -> String {
    String::from_utf8_lossy(response.body()).into_owned()
}

#[test]
fn entry_is_served_with_the_theme_first_and_content_untouched() {
    let (session, key, _) = fixture();
    let response = get_themed(
        &session,
        &key,
        Theme::Light,
        &format!("exec-page://{key}/index.html"),
    );
    assert_eq!(response.status(), StatusCode::OK);
    let html = body(&response);
    assert!(html.contains(
        "<head><script>document.documentElement.setAttribute('data-exec-theme','light')</script><link"
    ));
    // Regression: artifact content containing `</script>` is passed through byte for byte.
    assert!(html.contains("var a='</script>';</script>"));
    assert!(response.headers().contains_key("Content-Security-Policy"));
    let root = get(&session, &key, &format!("exec-page://{key}/"));
    assert_eq!(root.status(), StatusCode::OK);
    assert!(body(&root).contains("'data-exec-theme','dark'"));
}

#[test]
fn assets_get_their_type_and_no_document_policy() {
    let (session, key, _) = fixture();
    let css = get(&session, &key, &format!("exec-page://{key}/styles/app.css"));
    assert_eq!(css.headers()["content-type"], "text/css; charset=utf-8");
    assert!(!css.headers().contains_key("Content-Security-Policy"));
    assert!(!body(&css).contains("data-exec-theme"));
    let json = get(
        &session,
        &key,
        &format!("exec-page://{key}/data/my%20file.json"),
    );
    assert_eq!(body(&json), "{\"n\":1}");
}

#[test]
fn traversal_hidden_manifest_and_other_origins_are_refused() {
    let (session, key, _) = fixture();
    for path in [
        "../x",
        "%2e%2e/x",
        "styles/../../x",
        ".exec/versions.json",
        "artifact.json",
        "%2e%2fartifact.json",
        "styles/",
    ] {
        let response = get(&session, &key, &format!("exec-page://{key}/{path}"));
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
    }
    // A page can never read through another artifact's origin, even for its own files.
    let other = origin_key(&session.worktree, "art_other");
    assert_eq!(
        get(&session, &key, &format!("exec-page://{other}/index.html")).status(),
        StatusCode::NOT_FOUND
    );
    let post = serve(
        &session,
        &key,
        Theme::Dark,
        &Request::builder()
            .method(Method::POST)
            .uri(format!("exec-page://{key}/index.html"))
            .body(Vec::new())
            .unwrap(),
    );
    assert_eq!(post.status(), StatusCode::METHOD_NOT_ALLOWED);
}

#[test]
fn a_version_session_serves_the_immutable_snapshot() {
    let (live, key, grant) = fixture();
    let files = crate::artifacts::test_support::files(&[("styles/app.css", "body{margin:9px}")]);
    write_artifact_files(
        &grant,
        Root::Saved,
        &live.slug,
        &EditRequest {
            writes: &files,
            deletes: &[],
            summary: None,
            title: None,
        },
    )
    .unwrap();
    let old = PageSession::new(
        &grant,
        Root::Saved,
        &live.artifact_id,
        &live.slug,
        Some("v1"),
        "index.html",
    );
    let css = format!("exec-page://{key}/styles/app.css");
    assert_eq!(body(&get(&old, &key, &css)), "body{margin:0}");
    assert_eq!(body(&get(&live, &key, &css)), "body{margin:9px}");
}

#[test]
fn xml_documents_receive_the_same_network_policy_as_html() {
    let (session, key, grant) = fixture();
    let files = crate::artifacts::test_support::files(&[(
        "payload.xml",
        "<html xmlns=\"http://www.w3.org/1999/xhtml\"><script>window.active=true;</script></html>",
    )]);
    write_artifact_files(
        &grant,
        Root::Saved,
        &session.slug,
        &EditRequest {
            writes: &files,
            deletes: &[],
            summary: None,
            title: None,
        },
    )
    .unwrap();
    let xml = get(&session, &key, &format!("exec-page://{key}/payload.xml"));
    let html = get(&session, &key, &format!("exec-page://{key}/index.html"));
    assert_eq!(xml.status(), StatusCode::OK);
    assert_eq!(
        xml.headers().get("Content-Security-Policy"),
        html.headers().get("Content-Security-Policy")
    );
}

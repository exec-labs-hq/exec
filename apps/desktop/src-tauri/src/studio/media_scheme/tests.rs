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

fn request_reference(
    label: &str,
    request: &Request<Vec<u8>>,
) -> Result<(String, String, String), StatusCode> {
    match request_target(label, request)? {
        SchemeTarget::Original {
            project,
            hash,
            ext,
            kind: manifest::MediaKind::Image,
        } => Ok((project, hash, ext)),
        _ => Err(StatusCode::FORBIDDEN),
    }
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

#[test]
fn derived_scheme_route_accepts_strict_allow_list_and_blocks_part_failed_and_escape() {
    for file in [
        "poster-v1.jpg",
        "sprite-v1.jpg",
        "sprite-v1.json",
        "peaks-v1.bin",
        "peaks-v1.png",
        "proxy-v1.mp4",
    ] {
        for uri in [
            format!("exec-studio://cp_a/derived/{HASH}/{file}"),
            format!("http://exec-studio.localhost/cp_a/derived/{HASH}/{file}"),
        ] {
            assert_eq!(
                request_target("console", &request(&uri, "GET")).unwrap(),
                SchemeTarget::Derived {
                    project: "cp_a".into(),
                    hash: HASH.into(),
                    file: file.into(),
                },
                "{uri}"
            );
        }
    }

    for forbidden in [
        format!("exec-studio://cp_a/derived/{HASH}/poster-v1.jpg.part"),
        format!("exec-studio://cp_a/derived/{HASH}/poster-v1.failed"),
        format!("exec-studio://cp_a/derived/{HASH}/proxy-v1.mp4.part"),
        format!("exec-studio://cp_a/derived/{HASH}/../{HASH}.mp4"),
        "exec-studio://cp_a/derived/notahash/poster-v1.jpg".into(),
        format!("exec-studio://other/derived/{HASH}/poster-v1.jpg"),
        format!("exec-studio://cp_a/derived/{HASH}/poster-v1.jpg/extra"),
    ] {
        assert_eq!(
            request_target("console", &request(&forbidden, "GET")),
            Err(StatusCode::FORBIDDEN),
            "{forbidden}"
        );
    }

    let valid_uri = format!("exec-studio://cp_a/derived/{HASH}/poster-v1.jpg");
    assert_eq!(
        request_target("auth", &request(&valid_uri, "GET")),
        Err(StatusCode::FORBIDDEN)
    );
    assert_eq!(
        request_target("console", &request(&valid_uri, "POST")),
        Err(StatusCode::METHOD_NOT_ALLOWED)
    );
}

#[test]
fn read_derived_response_serves_200_206_404_and_blocks_part_failed_and_symlink() {
    let dir = std::env::temp_dir().join(format!("studio-derived-serve-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).unwrap();
    let canonical = dir.canonicalize().unwrap();
    let project = crate::studio::test_project::project(canonical.clone(), 1);
    let hash_dir = canonical.join("media").join("derived").join(HASH);
    std::fs::create_dir_all(&hash_dir).unwrap();

    // Missing derived asset returns 404.
    assert_eq!(
        derived::read_derived_response(&project, HASH, "poster-v1.jpg", None).unwrap_err(),
        StatusCode::NOT_FOUND
    );

    // Plain GET on poster returns 200 OK with exact bytes and image/jpeg.
    let poster_bytes = b"fake-jpeg-poster-bytes";
    std::fs::write(hash_dir.join("poster-v1.jpg"), poster_bytes).unwrap();
    let ok = derived::read_derived_response(&project, HASH, "poster-v1.jpg", None).unwrap();
    assert_eq!(ok.status(), StatusCode::OK);
    assert_eq!(ok.headers()[header::CONTENT_TYPE], "image/jpeg");
    assert_eq!(ok.body().as_slice(), poster_bytes);

    // Range GET on proxy returns 206 Partial Content with Content-Range.
    std::fs::write(hash_dir.join("proxy-v1.mp4"), b"0123456789abcdef").unwrap();
    let partial =
        derived::read_derived_response(&project, HASH, "proxy-v1.mp4", Some("bytes=2-5")).unwrap();
    assert_eq!(partial.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(partial.headers()[header::CONTENT_TYPE], "video/mp4");
    assert_eq!(partial.headers()[header::CONTENT_RANGE], "bytes 2-5/16");
    assert_eq!(partial.body().as_slice(), b"2345");

    // `.part` and `.failed` are ALWAYS forbidden even if present on disk.
    std::fs::write(hash_dir.join("poster-v1.jpg.part"), b"partial").unwrap();
    std::fs::write(hash_dir.join("poster-v1.failed"), b"stderr").unwrap();
    assert_eq!(
        derived::read_derived_response(&project, HASH, "poster-v1.jpg.part", None).unwrap_err(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        derived::read_derived_response(&project, HASH, "poster-v1.failed", None).unwrap_err(),
        StatusCode::FORBIDDEN
    );

    // Symlink derived asset is refused with 403.
    #[cfg(unix)]
    {
        let outside = canonical.join("secret.txt");
        std::fs::write(&outside, b"secret").unwrap();
        std::os::unix::fs::symlink(&outside, hash_dir.join("peaks-v1.png")).unwrap();
        assert_eq!(
            derived::read_derived_response(&project, HASH, "peaks-v1.png", None).unwrap_err(),
            StatusCode::FORBIDDEN
        );
    }

    let _ = std::fs::remove_dir_all(&canonical);
}

#[test]
fn export_viewer_handle_route_serves_ranges_enforces_epoch_and_bounds_handles() {
    let pid = "cp_11111111-1111-1111-1111-111111111111";
    let handle_hex = "a".repeat(64);
    let uri = format!("exec-studio://{pid}/export/{handle_hex}.mp4");
    assert_eq!(
        request_target("console", &request(&uri, "GET")).unwrap(),
        SchemeTarget::Export {
            project: pid.into(),
            handle: handle_hex,
        }
    );
    assert_eq!(
        request_target("auth", &request(&uri, "GET")),
        Err(StatusCode::FORBIDDEN)
    );
    assert_eq!(
        request_target(
            "console",
            &request(&format!("exec-studio://{pid}/export/not_hex.mp4"), "GET")
        ),
        Err(StatusCode::FORBIDDEN)
    );

    let raw_dir = std::env::temp_dir().join(format!("studio-exp-serve-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&raw_dir).unwrap();
    let dir = raw_dir.canonicalize().unwrap();
    let mp4 = dir.join("out.mp4");
    std::fs::write(&mp4, b"0000ftypisom0123456789").unwrap();

    let reg = crate::studio::media_registry::MediaRegistry::new();
    let mut handles = Vec::new();
    for _ in 0..10 {
        handles.push(reg.register_export_handle(pid, 3, 3, &mp4).unwrap());
    }
    // Bounded at MAX_EXPORT_HANDLES (8): oldest 2 evicted, newest still valid.
    assert!(reg.resolve_export_handle(pid, &handles[0], 3).is_err());
    let latest = reg
        .resolve_export_handle(pid, handles.last().unwrap(), 3)
        .unwrap();
    let r206 = export_serve::build_export_range_response(&latest, 3, Some("bytes=4-7")).unwrap();
    assert_eq!(r206.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(r206.body().as_slice(), b"ftyp");
    assert_eq!(
        export_serve::build_export_range_response(&latest, 4, None).unwrap_err(),
        StatusCode::FORBIDDEN
    );
    reg.clear();
    assert!(reg
        .resolve_export_handle(pid, handles.last().unwrap(), 3)
        .is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

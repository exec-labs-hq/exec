use super::*;

fn request(method: &str, origin: &str, capability: &str) -> Request<Vec<u8>> {
    Request::builder()
        .method(method)
        .uri(format!("exec-doc://{capability}"))
        .header(header::ORIGIN, origin)
        .header(header::RANGE, "bytes=0-3")
        .body(Vec::new())
        .unwrap()
}

#[test]
fn console_fetch_reads_the_exact_range_and_exposes_its_headers() {
    let path = std::env::temp_dir().join(format!("exec-fetch-{}.jpg", uuid::Uuid::new_v4()));
    std::fs::write(&path, [0xff, 0xd8, 0xff, 0xe0]).unwrap();
    let registry = DocumentRegistry::new();
    let source = registry.mint_exact(&path.canonicalize().unwrap()).unwrap();
    for origin in [
        "http://localhost:5173",
        "http://127.0.0.1:5174",
        "tauri://localhost",
        "http://tauri.localhost",
        "https://tauri.localhost",
    ] {
        let response = handle(&registry, &request("GET", origin, &source.capability_id));
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.body(), &[0xff, 0xd8, 0xff, 0xe0]);
        let headers = response.headers();
        assert_eq!(headers[header::CONTENT_RANGE], "bytes 0-3/4");
        assert_eq!(headers[header::ACCESS_CONTROL_ALLOW_ORIGIN], origin);
        assert_eq!(
            headers[header::ACCESS_CONTROL_EXPOSE_HEADERS],
            "Content-Range, Content-Length, Accept-Ranges"
        );
        assert_eq!(headers[header::VARY], "Origin");
    }
    let legacy = Request::builder()
        .uri(format!("exec-doc://{}", source.capability_id))
        .body(Vec::new())
        .unwrap();
    assert_eq!(handle(&registry, &legacy).status(), StatusCode::OK);
    let denied = handle(
        &registry,
        &request("GET", "https://example.com", &source.capability_id),
    );
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    assert!(denied.body().is_empty());
    std::fs::remove_file(path).unwrap();
}

#[test]
fn console_range_preflight_needs_no_capability_and_reads_no_bytes() {
    let registry = DocumentRegistry::new();
    let response = handle(
        &registry,
        &request("OPTIONS", "http://localhost:5173", "abc"),
    );
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert!(response.body().is_empty());
    let headers = response.headers();
    assert_eq!(
        headers[header::ACCESS_CONTROL_ALLOW_ORIGIN],
        "http://localhost:5173"
    );
    assert_eq!(
        headers[header::ACCESS_CONTROL_ALLOW_METHODS],
        "GET, OPTIONS"
    );
    assert_eq!(headers[header::ACCESS_CONTROL_ALLOW_HEADERS], "Range");
}

#[test]
fn foreign_origins_and_write_methods_cannot_read_documents() {
    let registry = DocumentRegistry::new();
    for origin in ["https://example.com", "http://localhost:5174", "null"] {
        let response = handle(&registry, &request("OPTIONS", origin, "abc"));
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert!(!response
            .headers()
            .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));
    }
    let response = handle(&registry, &request("POST", "http://localhost:5173", "abc"));
    assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert!(response.body().is_empty());
}

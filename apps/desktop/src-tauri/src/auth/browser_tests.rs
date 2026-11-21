use super::{loopback_request, request_target, validate_callback, LoopbackRequest};
use tauri::Url;

#[test]
fn accepts_only_exact_clerk_browser_callback_routes() {
    for valid in [
        "http://127.0.0.1:47821/auth/callback?__clerk_status=verified",
        "exec://auth/callback?__clerk_status=verified",
    ] {
        assert!(validate_callback(&Url::parse(valid).unwrap()).is_ok());
    }
    for invalid in [
        "https://127.0.0.1:47821/auth/callback?state=x",
        "http://localhost:47821/auth/callback?state=x",
        "http://127.0.0.1:47822/auth/callback?state=x",
        "http://127.0.0.1:47821/wrong?state=x",
        "exec://attacker/callback?state=x",
        "exec://auth/callback",
        "exec://auth/callback?state=x#fragment",
    ] {
        assert!(
            validate_callback(&Url::parse(invalid).unwrap()).is_err(),
            "accepted {invalid}"
        );
    }
}

#[test]
fn loopback_listener_accepts_only_bounded_get_targets() {
    assert_eq!(
        request_target("GET /auth/callback?state=x HTTP/1.1"),
        Some("/auth/callback?state=x")
    );
    assert!(request_target("POST /auth/callback?state=x HTTP/1.1").is_none());
    assert!(request_target("GET https://attacker.example/?state=x HTTP/1.1").is_none());
    assert!(matches!(
        loopback_request("/auth/callback?state=x"),
        Some(LoopbackRequest::Callback(_))
    ));
    assert!(matches!(
        loopback_request("/auth/callback"),
        Some(LoopbackRequest::Callback(_))
    ));
    assert!(matches!(
        loopback_request("/auth/continue"),
        Some(LoopbackRequest::Continue)
    ));
    assert!(matches!(
        loopback_request("/auth/exec.css"),
        Some(LoopbackRequest::Styles)
    ));
    assert!(matches!(
        loopback_request("/auth/continue.js"),
        Some(LoopbackRequest::Script)
    ));
    assert!(matches!(
        loopback_request("/auth/exec-wordmark.png"),
        Some(LoopbackRequest::Wordmark)
    ));
    assert!(matches!(
        loopback_request("/auth/exec-icon.png"),
        Some(LoopbackRequest::Icon)
    ));
    assert!(loopback_request("/auth/continue?state=x").is_none());
    assert!(loopback_request("/auth/exec.css?state=x").is_none());
    assert!(loopback_request("/wrong?state=x").is_none());
    assert_eq!(
        validate_callback(&Url::parse("http://127.0.0.1:47821/auth/callback").unwrap()),
        Err("callback_query_missing".to_string())
    );
}

#[test]
fn browser_continuation_uses_exec_design_and_never_replays_the_oauth_callback() {
    assert!(super::CONTINUATION_HTML.contains("Open the desktop app"));
    for html in [super::CONTINUATION_HTML, super::FAILURE_HTML] {
        assert!(html.contains(r#"href="/auth/exec-icon.png""#));
        assert!(html.contains(r#"class="brand-mark" src="/auth/exec-icon.png""#));
        assert!(html.contains(r#"class="wordmark"><img src="/auth/exec-wordmark.png""#));
    }
    assert!(super::CONTINUATION_HTML.contains("/auth/exec.css"));
    assert!(super::CONTINUATION_HTML.contains("/auth/continue.js"));
    assert!(super::CONTINUATION_SCRIPT.contains("fetch('/auth/continue'"));
    assert!(super::CONTINUATION_SCRIPT.contains("Signed in as "));
    assert!(super::CONTINUATION_SCRIPT.contains("Start a new sign-in attempt there."));
    assert!(super::CONTINUATION_SCRIPT.contains("replaceState"));
    assert!(super::CONTINUATION_SCRIPT.contains("exec_auth_continuation"));
    assert!(!super::CONTINUATION_HTML.contains("/auth/callback"));
    assert!(super::CONTINUATION_STYLES.contains("--background: #07050b"));
    assert!(super::CONTINUATION_STYLES.contains("--accent: #664fb5"));
    assert!(super::CONTINUATION_STYLES.contains("height: 2.5rem;"));
    assert!(super::CONTINUATION_STYLES.contains("align-items: center"));
    assert_eq!(&super::WORDMARK_PNG[..8], b"\x89PNG\r\n\x1a\n");
    assert_eq!(super::ICON_PNG, include_bytes!("../../icons/128x128.png"));
}

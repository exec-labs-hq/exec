use std::cell::Cell;

use super::{browser, dispatch_browser_callback};

#[test]
fn exact_continue_only_foregrounds_without_entering_oauth_authority() {
    let url = tauri::Url::parse("exec://auth/continue").unwrap();
    let callbacks = Cell::new(0);
    let foregrounds = Cell::new(0);
    let result = dispatch_browser_callback(
        &url,
        |url| {
            callbacks.set(callbacks.get() + 1);
            browser::validate_callback(url)
        },
        || foregrounds.set(foregrounds.get() + 1),
    );

    assert_eq!(result, Ok(()));
    assert_eq!(foregrounds.get(), 1);
    assert_eq!(callbacks.get(), 0);
}

#[test]
fn malformed_continue_never_foregrounds_and_retains_oauth_refusal() {
    for raw in [
        "http://auth/continue",
        "exec://other/continue",
        "exec://auth:47821/continue",
        "exec://user@auth/continue",
        "exec://user:password@auth/continue",
        "exec://auth/continue?",
        "exec://auth/continue?rotating_token_nonce=test",
        "exec://auth/continue#",
        "exec://auth/continue#fragment",
        "exec://auth/continue/",
        "exec://auth/%63ontinue",
        "exec://auth/Continue",
    ] {
        let url = tauri::Url::parse(raw).unwrap();
        let callbacks = Cell::new(0);
        let foregrounds = Cell::new(0);
        let expected = browser::validate_callback(&url);
        assert!(expected.is_err(), "malformed control: {raw}");
        let result = dispatch_browser_callback(
            &url,
            |url| {
                callbacks.set(callbacks.get() + 1);
                browser::validate_callback(url)
            },
            || foregrounds.set(foregrounds.get() + 1),
        );

        assert_eq!(result, expected, "callback refusal: {raw}");
        assert_eq!(foregrounds.get(), 0, "foreground effect: {raw}");
        assert_eq!(callbacks.get(), 1, "callback control: {raw}");
    }
}

#[test]
fn oauth_controls_keep_exact_validation_and_never_use_continue_foreground() {
    for raw in [
        "exec://auth/callback?rotating_token_nonce=test",
        "http://127.0.0.1:47821/auth/callback?rotating_token_nonce=test",
        "exec://auth/callback",
        "exec://auth/callback?",
        "exec://auth/callback?nonce=test#fragment",
        "exec://user@auth/callback?nonce=test",
        "exec://auth:47821/callback?nonce=test",
        "http://127.0.0.1:47822/auth/callback?nonce=test",
    ] {
        let url = tauri::Url::parse(raw).unwrap();
        let callbacks = Cell::new(0);
        let foregrounds = Cell::new(0);
        let expected = browser::validate_callback(&url);
        let result = dispatch_browser_callback(
            &url,
            |dispatched| {
                assert_eq!(dispatched, &url);
                callbacks.set(callbacks.get() + 1);
                browser::validate_callback(dispatched)
            },
            || foregrounds.set(foregrounds.get() + 1),
        );

        assert_eq!(result, expected, "OAuth validation: {raw}");
        assert_eq!(callbacks.get(), 1, "callback effect: {raw}");
        assert_eq!(foregrounds.get(), 0, "continue effect: {raw}");
    }
}

#[test]
fn oauth_authority_failure_is_preserved_after_dispatch() {
    let url = tauri::Url::parse("exec://auth/callback?nonce=test").unwrap();
    let foregrounds = Cell::new(0);
    let result = dispatch_browser_callback(
        &url,
        |_| Err("auth_unavailable".to_string()),
        || foregrounds.set(foregrounds.get() + 1),
    );

    assert_eq!(result, Err("auth_unavailable".to_string()));
    assert_eq!(foregrounds.get(), 0);
}

use super::client_commands::*;
use super::AuthService;

#[test]
fn clerk_client_token_cache_accepts_only_its_bounded_fixed_key() {
    assert_eq!(
        validate_client_token_input(CLERK_CLIENT_TOKEN_KEY, Some("client-token")),
        Ok(())
    );
    assert_eq!(
        validate_client_token_input("another-key", Some("client-token")),
        Err("auth_storage_key_invalid".into())
    );
    assert_eq!(
        validate_client_token_input(CLERK_CLIENT_TOKEN_KEY, Some("")),
        Err("auth_storage_value_invalid".into())
    );
    let oversized = "x".repeat(CLERK_CLIENT_TOKEN_MAX_BYTES + 1);
    assert_eq!(
        validate_client_token_input(CLERK_CLIENT_TOKEN_KEY, Some(&oversized)),
        Err("auth_storage_value_invalid".into())
    );
}

#[test]
fn unreadable_client_storage_is_reported_and_retried_without_erasure() {
    let service = AuthService::new();
    assert_eq!(
        load_client_token_with(&service, || Err(())),
        Err("auth_storage_read".into())
    );
    assert_eq!(
        load_client_token_with(&service, || Ok(Some("previous".into()))),
        Ok(Some("previous".into()))
    );
}

#[test]
fn failed_client_token_save_reports_failure_and_preserves_prior_cache() {
    let service = AuthService::new();
    save_client_token_with(&service, "previous".into(), |_| Ok(())).unwrap();
    assert!(save_client_token_with(&service, "replacement".into(), |_| Err(())).is_err());
    assert_eq!(
        load_client_token_with(&service, || panic!("cache expected"))
            .unwrap()
            .as_deref(),
        Some("previous")
    );
}

#[test]
fn unchanged_client_token_does_not_repeat_persistence() {
    let service = AuthService::new();
    save_client_token_with(&service, "same".into(), |_| Ok(())).unwrap();
    let writes = std::cell::Cell::new(0);
    save_client_token_with(&service, "same".into(), |_| {
        writes.set(writes.get() + 1);
        Ok(())
    })
    .unwrap();
    assert_eq!(writes.get(), 0);
}

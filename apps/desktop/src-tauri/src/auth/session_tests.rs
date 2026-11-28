use super::refresh::ensure_or_request_refresh_with;
use super::*;

fn user() -> PublicUser {
    PublicUser {
        id: "user_test123".into(),
        email: "person@example.com".into(),
        email_verified: true,
        display_name: "Test Person".into(),
        given_name: "Test".into(),
        family_name: "Person".into(),
        avatar_url: String::new(),
    }
}

#[tokio::test]
async fn synchronized_clerk_session_is_available_to_native_services() {
    let service = AuthService::new();
    let expires_at = chrono::Utc::now().timestamp() + 600;
    assert_eq!(
        service.synchronize("token".into(), expires_at, user()),
        Ok((1, true))
    );
    assert_eq!(service.current_user_id().as_deref(), Some("user_test123"));
    let session = service.ensure(120).await.expect("valid session");
    assert_eq!(
        (
            session.token.as_str(),
            session.expires_at,
            session.generation,
        ),
        ("token", expires_at, 1)
    );
}

#[tokio::test]
async fn expired_or_cleared_sessions_are_not_usable() {
    let service = AuthService::new();
    let expired = chrono::Utc::now().timestamp() - 1;
    assert_eq!(
        service.synchronize("token".into(), expired, user()),
        Err("expired_session".into())
    );
    let valid = chrono::Utc::now().timestamp() + 600;
    service
        .synchronize("token".into(), valid, user())
        .expect("valid session");
    assert!(service.clear().expect("clear session"));
    assert_eq!(service.ensure(0).await, Err("signed_out".into()));
}

#[test]
fn repeated_sync_and_clear_do_not_repeat_window_routing_transitions() {
    let service = AuthService::new();
    let expires_at = chrono::Utc::now().timestamp() + 600;
    assert_eq!(
        service.synchronize("token-1".into(), expires_at, user()),
        Ok((1, true))
    );
    assert_eq!(
        service.synchronize("token-2".into(), expires_at, user()),
        Ok((2, false))
    );
    assert!(service.clear().expect("first clear is a transition"));
    assert!(!service.clear().expect("second clear is a no-op"));
}

#[test]
fn browser_callback_is_consumed_exactly_once() {
    let service = AuthService::new();
    let callback = "exec://auth/callback?state=test".to_string();
    service.begin_oauth().unwrap();
    service
        .record_oauth_callback(callback.clone())
        .expect("record callback");

    assert_eq!(service.take_oauth_callback(), Ok(Some(callback)));
    assert_eq!(service.take_oauth_callback(), Ok(None));
}

#[tokio::test]
async fn expiring_session_waits_through_stale_sync_until_fresh_session_arrives() {
    let service = AuthService::new();
    let expires_at = chrono::Utc::now().timestamp() + 5;
    service
        .synchronize("token".into(), expires_at, user())
        .expect("unexpired session");
    let mut emitted_event = None;
    let refresh_service = service.clone();

    let session = ensure_or_request_refresh_with(&service, 10, Duration::from_secs(1), |event| {
        emitted_event = Some(event.to_string());
        tokio::spawn(async move {
            tokio::task::yield_now().await;
            refresh_service
                .synchronize(
                    "still-stale".into(),
                    chrono::Utc::now().timestamp() + 5,
                    user(),
                )
                .expect("stale synchronization is still an unexpired session");
            tokio::task::yield_now().await;
            refresh_service
                .synchronize("fresh".into(), chrono::Utc::now().timestamp() + 600, user())
                .expect("fresh synchronization");
        });
        Ok(())
    })
    .await
    .expect("refresh request");

    let session = session.expect("the admitted caller must receive the fresh session");
    assert_eq!(session.token, "fresh");
    assert_eq!(
        emitted_event.as_deref(),
        Some(crate::ipc::EV_AUTH_REFRESH_REQUIRED)
    );
}

#[tokio::test]
async fn expiring_session_refresh_wait_remains_bounded() {
    let service = AuthService::new();
    service
        .synchronize("token".into(), chrono::Utc::now().timestamp() + 5, user())
        .expect("unexpired session");

    let session = tokio::time::timeout(
        Duration::from_millis(100),
        ensure_or_request_refresh_with(&service, 10, Duration::from_millis(5), |_| Ok(())),
    )
    .await
    .expect("refresh admission must honor its own deadline")
    .expect("refresh event");

    assert!(session.is_none());
}

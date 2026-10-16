use super::*;

fn user(id: &str) -> PublicUser {
    PublicUser {
        id: id.into(),
        email: String::new(),
        email_verified: false,
        display_name: String::new(),
        given_name: String::new(),
        family_name: String::new(),
        avatar_url: String::new(),
    }
}

fn synchronize(service: &AuthService, id: &str) {
    service
        .synchronize(
            "fixture-token".into(),
            Utc::now().timestamp() + 600,
            user(id),
            ActiveOrganization::default(),
        )
        .unwrap();
}

fn idle_session() -> Arc<AuthService> {
    let service = AuthService::new();
    synchronize(&service, "person");
    // Simulate time passing while WebKit's refresh timer was suspended.
    service
        .session
        .write()
        .unwrap()
        .as_mut()
        .unwrap()
        .expires_at = Utc::now().timestamp() - 1;
    service
}

#[tokio::test]
async fn first_workspace_action_after_idle_waits_for_session_refresh() {
    let service = idle_session();
    assert_eq!(service.ensure(0).await, Err("session_expiring".into()));
    let epoch = service.transition_epoch();
    let refreshed = service.clone();
    let mut requests = 0;
    require_with(&service, Duration::from_secs(1), |event| {
        assert_eq!(event, crate::ipc::EV_AUTH_REFRESH_REQUIRED);
        requests += 1;
        tokio::spawn(async move {
            tokio::task::yield_now().await;
            synchronize(&refreshed, "person");
        });
        Ok(())
    })
    .await
    .expect("the original workspace request must continue after refresh");
    assert_eq!(requests, 1);
    assert_eq!(service.transition_epoch(), epoch);
    assert!(service.ensure(0).await.is_ok());
}

#[tokio::test]
async fn missing_refresh_response_is_bounded_and_retryable() {
    let service = idle_session();
    let mut requests = 0;
    let error = tokio::time::timeout(
        Duration::from_secs(1),
        require_with(&service, Duration::from_millis(5), |_| {
            requests += 1;
            Ok(())
        }),
    )
    .await
    .expect("session admission must stay bounded")
    .unwrap_err();
    assert_eq!(requests, 1);
    assert_eq!(error.code, "session_refreshing");
    assert!(error.retryable);
}

#[tokio::test]
async fn refreshed_session_for_another_account_cannot_admit_the_old_action() {
    let service = idle_session();
    let replacement = service.clone();
    let error = require_with(&service, Duration::from_secs(1), |_| {
        tokio::spawn(async move {
            replacement.clear().unwrap();
            synchronize(&replacement, "someone-else");
        });
        Ok(())
    })
    .await
    .unwrap_err();
    assert_eq!(error.code, "auth_stale");
    assert_eq!(service.current_user_id().as_deref(), Some("someone-else"));
}

#[tokio::test]
async fn fresh_session_proceeds_without_refresh() {
    let service = AuthService::new();
    synchronize(&service, "person");
    require_with(&service, Duration::from_millis(5), |_| panic!("no refresh"))
        .await
        .unwrap();
}

#[tokio::test]
async fn signed_out_and_pending_logout_never_request_refresh() {
    let service = AuthService::new();
    let error = require_with(&service, Duration::from_millis(5), |_| panic!("no refresh"))
        .await
        .unwrap_err();
    assert_eq!(error.code, "signed_out");
    synchronize(&service, "person");
    service.logout_pending.store(true, Ordering::Release);
    let error = require_with(&service, Duration::from_millis(5), |_| panic!("no refresh"))
        .await
        .unwrap_err();
    assert_eq!(error.code, "auth_logout_pending");
}

#[tokio::test]
async fn logout_during_refresh_stops_the_waiting_action() {
    let service = idle_session();
    let logging_out = service.clone();
    let error = require_with(&service, Duration::from_secs(1), |_| {
        tokio::spawn(async move {
            logging_out.clear().unwrap();
        });
        Ok(())
    })
    .await
    .unwrap_err();
    assert_eq!(error.code, "signed_out");
    assert_eq!(service.current_user_id(), None);
}

#[tokio::test]
async fn refresh_notification_failure_is_retryable_without_admission() {
    let service = idle_session();
    let error = require_with(&service, Duration::from_secs(1), |_| {
        Err("auth_unavailable".into())
    })
    .await
    .unwrap_err();
    assert_eq!(error.code, "auth_unavailable");
    assert!(error.retryable);
    assert_eq!(service.ensure(0).await, Err("session_expiring".into()));
}

#[tokio::test]
async fn session_lock_contention_cannot_exceed_the_callers_remaining_budget() {
    let service = AuthService::new();
    synchronize(&service, "person");
    let busy = service.clone();
    let (locked, ready) = tokio::sync::oneshot::channel();
    let (release, released) = std::sync::mpsc::channel();
    let worker = std::thread::spawn(move || {
        let _guard = busy.transition_lock.lock().unwrap();
        locked.send(()).unwrap();
        released.recv_timeout(Duration::from_secs(1)).unwrap();
    });
    ready.await.unwrap();
    let result = tokio::time::timeout(
        Duration::from_millis(100),
        require_with(&service, Duration::from_millis(5), |_| panic!("no refresh")),
    )
    .await;
    release.send(()).unwrap();
    worker.join().unwrap();
    let error = result
        .expect("admission exceeded the caller's budget")
        .unwrap_err();
    assert_eq!(error.code, "session_refreshing");
    assert!(error.retryable);
}

#[test]
fn workspace_epoch_fence_preserves_pending_logout_policy() {
    let service = AuthService::new();
    synchronize(&service, "person");
    let epoch = service.transition_epoch();
    require_workspace_epoch(&service, epoch).unwrap();
    service.logout_pending.store(true, Ordering::Release);
    let error = require_workspace_epoch(&service, epoch).unwrap_err();
    assert_eq!(error.code, "auth_logout_pending");
    assert!(!error.retryable);
}

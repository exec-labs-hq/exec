use super::session_sync::{sync_session_with, SessionAuthBridge};
use super::*;
use std::sync::atomic::AtomicUsize;

struct Bridge;
impl SessionAuthBridge for Bridge {
    fn update_auth(&self, _: String, _: i64, _: u64) {}
}
fn payload(epoch: u64) -> ClerkSessionSync {
    ClerkSessionSync {
        auth_epoch: epoch,
        token: "header.eyJvcmdfaWQiOiJvcmdfYWNtZSJ9.signature".into(),
        expires_at: Utc::now().timestamp() + 600,
        user: PublicUser {
            id: "user_account".into(),
            email: String::new(),
            email_verified: false,
            display_name: String::new(),
            given_name: String::new(),
            family_name: String::new(),
            avatar_url: String::new(),
        },
    }
}

#[test]
fn superseded_token_completion_cannot_publish_background_authority() {
    let service = AuthService::new();
    let started = service.transition_epoch();
    service.clear().unwrap();
    let published = AtomicUsize::new(0);
    assert_eq!(
        sync_session_with(
            &service,
            &Bridge,
            payload(started),
            |_| {
                published.fetch_add(1, Ordering::SeqCst);
                Ok(())
            },
            |_| panic!("no stale event")
        ),
        Err("auth_stale".into())
    );
    assert_eq!(published.load(Ordering::SeqCst), 0);
    assert_eq!(service.current_user_id(), None);
}

#[test]
fn publication_and_logout_share_the_entire_durable_transition() {
    let service = AuthService::new();
    let observed = service.clone();
    sync_session_with(
        &service,
        &Bridge,
        payload(service.transition_epoch()),
        |_| {
            assert!(
                observed.transition_lock.try_lock().is_err(),
                "publication must hold the logout lock"
            );
            assert_eq!(
                observed.current_user_id(),
                None,
                "failed persistence must not commit the candidate"
            );
            Ok(())
        },
        |_| {
            assert!(
                observed.transition_lock.try_lock().is_err(),
                "forwarding and events must finish inside the same transition"
            );
            assert_eq!(observed.current_user_id().as_deref(), Some("user_account"));
        },
    )
    .unwrap();
}

#[test]
fn ordinary_token_refresh_preserves_lifecycle_epoch() {
    let service = AuthService::new();
    let epoch = service.transition_epoch();
    sync_session_with(&service, &Bridge, payload(epoch), |_| Ok(()), |_| {}).unwrap();
    let epoch = service.transition_epoch();
    sync_session_with(&service, &Bridge, payload(epoch), |_| Ok(()), |_| {}).unwrap();
    assert_eq!(service.transition_epoch(), epoch);
    service.clear().unwrap();
    assert_ne!(service.transition_epoch(), epoch);
}

#[test]
fn browser_callback_started_before_logout_is_not_forwarded() {
    let service = AuthService::new();
    service.begin_oauth().unwrap();
    service.clear().unwrap();
    assert_eq!(
        service.record_oauth_callback("exec://auth/callback?state=old".into()),
        Err("auth_stale".into())
    );
    assert_eq!(service.take_oauth_callback().unwrap(), None);
    service.begin_oauth().unwrap();
    service
        .record_oauth_callback("exec://auth/callback?state=new".into())
        .unwrap();
    assert!(service.take_oauth_callback().unwrap().is_some());
}

#[tokio::test(flavor = "current_thread")]
async fn native_session_admission_does_not_block_the_async_runtime_on_storage() {
    let service = AuthService::new();
    sync_session_with(
        &service,
        &Bridge,
        payload(service.transition_epoch()),
        |_| Ok(()),
        |_| {},
    )
    .unwrap();
    let worker_service = service.clone();
    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let worker = std::thread::spawn(move || {
        let _guard = worker_service.transition_lock.lock().unwrap();
        locked_tx.send(()).unwrap();
        std::thread::sleep(Duration::from_millis(100));
    });
    locked_rx.recv().unwrap();
    let started = std::time::Instant::now();
    tokio::select! {
        _ = tokio::time::sleep(Duration::from_millis(1)) => {},
        result = service.ensure(0) => { result.unwrap(); }
    }
    let elapsed = started.elapsed();
    worker.join().unwrap();
    assert!(
        elapsed < Duration::from_millis(50),
        "storage must not block the async timer: {elapsed:?}"
    );
}

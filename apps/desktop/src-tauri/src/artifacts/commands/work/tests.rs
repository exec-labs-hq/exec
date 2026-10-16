use std::future::{poll_fn, Future};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::task::Poll;
use std::time::Duration;

use crate::auth::{ActiveOrganization, AuthService, PublicUser};

#[derive(Clone, Copy)]
enum Change {
    Logout,
    Account,
    Workspace,
    Role,
    Refresh,
}

fn synchronize(auth: &AuthService, id: &str, workspace: &str, role: &str) {
    auth.synchronize(
        "fixture-token".into(),
        chrono::Utc::now().timestamp() + 600,
        PublicUser {
            id: id.into(),
            email: String::new(),
            email_verified: false,
            display_name: String::new(),
            given_name: String::new(),
            family_name: String::new(),
            avatar_url: String::new(),
        },
        ActiveOrganization {
            id: Some(workspace.into()),
            role: Some(role.into()),
        },
    )
    .unwrap();
}

fn session() -> Arc<AuthService> {
    let auth = AuthService::new();
    synchronize(&auth, "person", "org_first", "org:admin");
    auth
}

fn change(auth: &AuthService, change: Change) {
    match change {
        Change::Logout => {
            auth.clear().unwrap();
        }
        Change::Account => synchronize(auth, "other", "org_first", "org:admin"),
        Change::Workspace => synchronize(auth, "person", "org_second", "org:admin"),
        Change::Role => synchronize(auth, "person", "org_first", "org:member"),
        Change::Refresh => synchronize(auth, "person", "org_first", "org:admin"),
    }
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .max_blocking_threads(1)
        .build()
        .unwrap()
}

fn queued(change_kind: Change) {
    let runtime = runtime();
    let auth = session();
    let epoch = auth.transition_epoch();
    let called = Arc::new(AtomicBool::new(false));
    let ran = called.clone();
    let (started, ready) = tokio::sync::oneshot::channel();
    let (release, released) = std::sync::mpsc::channel();
    let blocker = runtime.spawn_blocking(move || {
        started.send(()).unwrap();
        released.recv_timeout(Duration::from_secs(5)).unwrap();
    });
    runtime.block_on(async {
        ready.await.unwrap();
        let mut work = Box::pin(super::run(auth.clone(), epoch, move || {
            ran.store(true, Ordering::Release);
            Ok(())
        }));
        // Queue the worker behind the blocker before changing the real session.
        poll_fn(|cx| {
            assert!(work.as_mut().poll(cx).is_pending());
            Poll::Ready(())
        })
        .await;
        change(&auth, change_kind);
        release.send(()).unwrap();
        blocker.await.unwrap();
        let result = work.await;
        if matches!(change_kind, Change::Refresh) {
            result.unwrap();
            assert!(called.load(Ordering::Acquire));
        } else {
            assert_eq!(result.unwrap_err().code, "auth_stale");
            assert!(!called.load(Ordering::Acquire));
        }
    });
}

#[test]
fn queued_work_stops_after_logout() {
    queued(Change::Logout);
}

#[test]
fn queued_work_stops_after_account_change() {
    queued(Change::Account);
}

#[test]
fn queued_work_stops_after_workspace_change() {
    queued(Change::Workspace);
}

#[test]
fn queued_work_stops_after_role_change() {
    queued(Change::Role);
}

#[test]
fn queued_work_accepts_a_refresh_of_the_same_principal() {
    queued(Change::Refresh);
}

#[test]
fn work_hides_output_if_the_account_changes_while_running() {
    let runtime = runtime();
    let auth = session();
    let epoch = auth.transition_epoch();
    let changed = auth.clone();
    let result = runtime.block_on(super::run(auth, epoch, move || {
        change(&changed, Change::Account);
        Ok("old-account-private-result")
    }));
    assert_eq!(result.unwrap_err().code, "auth_stale");
}

#[test]
fn current_work_preserves_its_original_error_without_retrying() {
    let runtime = runtime();
    let auth = session();
    let epoch = auth.transition_epoch();
    let called = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let calls = called.clone();
    let result = runtime.block_on(super::run(auth, epoch, move || {
        calls.fetch_add(1, Ordering::AcqRel);
        Err::<(), _>(exec_domain::reliability::ServiceError::new(
            "fixture",
            "Original error.",
            false,
        ))
    }));
    assert_eq!(result.unwrap_err().code, "fixture");
    assert_eq!(called.load(Ordering::Acquire), 1);
}

#[test]
fn cancelled_waiter_keeps_capacity_until_its_queued_work_finishes() {
    let runtime = runtime();
    let auth = session();
    let epoch = auth.transition_epoch();
    let capacity = Arc::new(tokio::sync::Semaphore::new(1));
    let permit = capacity.clone().try_acquire_owned().unwrap();
    let (started, ready) = tokio::sync::oneshot::channel();
    let (release, released) = std::sync::mpsc::channel();
    let blocker = runtime.spawn_blocking(move || {
        started.send(()).unwrap();
        released.recv_timeout(Duration::from_secs(5)).unwrap();
    });
    runtime.block_on(async {
        ready.await.unwrap();
        let (finished, done) = tokio::sync::oneshot::channel();
        let mut work = Box::pin(super::run(auth, epoch, move || {
            let _permit = permit;
            finished.send(()).unwrap();
            Ok(())
        }));
        poll_fn(|cx| {
            assert!(work.as_mut().poll(cx).is_pending());
            Poll::Ready(())
        })
        .await;
        drop(work);
        assert_eq!(capacity.available_permits(), 0);
        release.send(()).unwrap();
        blocker.await.unwrap();
        done.await.unwrap();
    });
    runtime.shutdown_timeout(Duration::from_secs(5));
    assert_eq!(capacity.available_permits(), 1);
}

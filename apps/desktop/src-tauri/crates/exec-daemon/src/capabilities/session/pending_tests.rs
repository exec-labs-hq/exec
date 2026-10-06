use super::*;
use std::future::Future;
use std::task::{Context, Poll, Waker};

struct Controls;
impl SessionControl for Controls {
    fn request_credential(&self, _: String, _: u64, _: i64) -> bool {
        true
    }
    fn request_shell_effect(&self, _: String, _: u64, _: WireShellEffect) -> bool {
        false
    }
}

fn authority() -> Arc<SessionAuthority> {
    let authority = SessionAuthority::new();
    authority.bind(
        "connection".into(),
        Some(VerifiedPrincipal {
            user_id: "user".into(),
            organization_id: None,
            organization_role: None,
        }),
        1,
        Arc::new(Controls),
    );
    authority
}

#[test]
fn credential_timeouts_remove_the_pending_reply_without_an_account_change() {
    let authority = authority();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    assert!(runtime
        .block_on(authority.credential_with_wait(Duration::ZERO))
        .is_err());
    assert!(
        lock(&authority.state).pending.is_empty(),
        "timed-out replies must be removed"
    );
}

#[test]
fn cancelling_a_credential_future_removes_its_pending_reply() {
    let authority = authority();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let _entered = runtime.enter();
    let mut context = Context::from_waker(Waker::noop());
    let mut request = Box::pin(authority.credential());
    assert!(matches!(request.as_mut().poll(&mut context), Poll::Pending));
    assert_eq!(lock(&authority.state).pending.len(), 1);
    drop(request);
    assert!(
        lock(&authority.state).pending.is_empty(),
        "cancelled replies must be removed"
    );
}

#[test]
fn credential_admission_is_bounded_and_recovers_when_a_waiter_is_cancelled() {
    let authority = authority();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let _entered = runtime.enter();
    let mut context = Context::from_waker(Waker::noop());
    let mut requests = Vec::new();
    for _ in 0..64 {
        let mut request = Box::pin(authority.credential());
        assert!(matches!(request.as_mut().poll(&mut context), Poll::Pending));
        requests.push(request);
    }
    let mut excess = Box::pin(authority.credential());
    assert!(
        matches!(excess.as_mut().poll(&mut context), Poll::Ready(Err(_))),
        "a saturated credential queue must refuse further admission"
    );
    assert_eq!(lock(&authority.state).pending.len(), 64);
    requests.pop();
    let mut replacement = Box::pin(authority.credential());
    assert!(matches!(
        replacement.as_mut().poll(&mut context),
        Poll::Pending
    ));
    assert_eq!(lock(&authority.state).pending.len(), 64);
}

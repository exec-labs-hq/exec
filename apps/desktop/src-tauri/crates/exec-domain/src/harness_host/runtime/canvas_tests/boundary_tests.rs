//! The three staggered PHYSICAL boundaries, each a separate test with the REAL bridge, REAL reader and
//! observer, and the REAL `bridge.shutdown()`; the exact `StopFacts` are read from the slot's captured
//! witness. Each asserts two manual retries keep the slot `Closing` (capacity, revoked token, MCP invalid,
//! no replacement, no `retired`), then success exactly once only after BOTH facts.
//! Not covered, by name: the content-worker drain cannot be stalled independently without a new
//! constructor, and the writer-watchdog takeover has no owning fixture. The witness proves the Host group
//! LEADER was reaped and the reader cleaned up; no descendant fact is claimed.
use std::time::Duration;

use super::super::canvas_control::close_canvas_session_bounded;
use super::super::*;
use super::fixture::*;
use super::gate::GateHold;

#[tokio::test(flavor = "multi_thread")]
async fn boundary_a_reader_cleanup_is_complete_while_the_child_is_alive_so_nothing_is_reclaimed() {
    let f = fixture();
    let id = open_canvas_session(f.runtime.clone(), open(&f, far()))
        .await
        .unwrap()
        .binding
        .session_id;
    std::fs::write(f.core.path().join("hold-exit"), b"").unwrap();
    let bridge = running_bridge(&f);
    *f.runtime.state.lock().unwrap() = RuntimeState::Vacant;
    std::fs::write(f.core.path().join("eof"), b"").unwrap();
    let cleaned_only = StopProof::Pending(StopFacts {
        process_reaped: false,
        reader_cleaned: true,
    });
    until(|| f.stop_facts(&id) == cleaned_only).await;
    for _ in 0..2 {
        assert_retained_while_pending(&f, &id).await;
    }
    let stopper = std::thread::spawn({
        let bridge = bridge.clone();
        move || bridge.shutdown()
    });
    stopper.join().unwrap();
    close_canvas_session_bounded(
        f.runtime.clone(),
        "user-1",
        &retained(&id),
        Duration::from_secs(10),
    )
    .await
    .unwrap();
    assert_eq!(events(&f, "retired"), 1);
    assert!(f.runtime.scoped_sessions.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn boundary_b_the_child_is_reaped_while_the_real_observer_cleanup_is_held_so_nothing_is_reclaimed(
) {
    let f = fixture();
    let id = open_canvas_session(f.runtime.clone(), open(&f, far()))
        .await
        .unwrap()
        .binding
        .session_id;
    let hold = GateHold::take(&f.runtime);
    let bridge = running_bridge(&f);
    *f.runtime.state.lock().unwrap() = RuntimeState::Vacant;
    bridge.shutdown();
    let reaped_only = StopProof::Pending(StopFacts {
        process_reaped: true,
        reader_cleaned: false,
    });
    until(|| f.stop_facts(&id) == reaped_only).await;
    for _ in 0..2 {
        assert_retained_while_pending(&f, &id).await;
    }
    hold.release();
    close_canvas_session_bounded(
        f.runtime.clone(),
        "user-1",
        &retained(&id),
        Duration::from_secs(10),
    )
    .await
    .unwrap();
    assert_eq!(
        events(&f, "retired"),
        1,
        "reclaimed exactly once, only after BOTH facts"
    );
    assert!(f.runtime.scoped_sessions.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn boundary_c_both_facts_are_missing_while_a_real_shutdown_is_in_flight() {
    // `runtime.shutdown()` sets Vacant BEFORE `bridge.shutdown()`. `hold-exit` makes the host ignore the
    // frame, so the real shutdown takes the child out of its Mutex, waits its grace, then `kill_tree`.
    // The test waits for the host's own `shutdown-received` marker instead of guessing a delay.
    let f = fixture();
    let id = open_canvas_session(f.runtime.clone(), open(&f, far()))
        .await
        .unwrap()
        .binding
        .session_id;
    std::fs::write(f.core.path().join("hold-exit"), b"").unwrap();
    let bridge = running_bridge(&f);
    *f.runtime.state.lock().unwrap() = RuntimeState::Vacant;
    let stopper = std::thread::spawn({
        let bridge = bridge.clone();
        move || bridge.shutdown()
    });
    until(|| f.core.path().join("shutdown-received").exists()).await;
    assert_eq!(
        f.stop_facts(&id),
        StopProof::Pending(StopFacts::default()),
        "child alive and reader alive"
    );
    for _ in 0..2 {
        assert_retained_while_pending(&f, &id).await;
    }
    assert!(
        lines(&f, "closes.jsonl").is_empty(),
        "nothing was sent: the captured bridge is not the running one"
    );
    stopper.join().unwrap();
    close_canvas_session_bounded(
        f.runtime.clone(),
        "user-1",
        &retained(&id),
        Duration::from_secs(10),
    )
    .await
    .unwrap();
    assert!(f.runtime.scoped_sessions.lock().unwrap().is_empty());
    assert_eq!(
        events(&f, "retired"),
        1,
        "reclaimed exactly once, only after BOTH facts were acknowledged"
    );
}

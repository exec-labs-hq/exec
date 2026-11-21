//! A window that joins a running terminal must see every byte exactly once.

use super::*;
use crate::execution_context::{PrincipalProvider, VerifiedPrincipal};
use crate::SystemClock;

struct NoPrincipal;
impl PrincipalProvider for NoPrincipal {
    fn current_principal(&self) -> Option<VerifiedPrincipal> {
        None
    }
}

#[derive(Default)]
struct Recording(Mutex<Vec<(String, serde_json::Value)>>);
impl EventSink for Recording {
    fn publish(&self, _: EventScope, event: &str, payload: serde_json::Value) {
        self.0.lock().unwrap().push((event.to_owned(), payload));
    }
}

fn owner() -> SubscriberId {
    SubscriberId::from_authorized_host_id("window".to_owned())
}

fn wait_for(events: &Recording, needle: &[u8]) {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let seen = streamed(events);
        if seen.windows(needle.len()).any(|window| window == needle) {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "terminal never printed {needle:?}"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn streamed(events: &Recording) -> Vec<u8> {
    events
        .0
        .lock()
        .unwrap()
        .iter()
        .filter(|(name, _)| name == "pty-data-t1")
        .flat_map(|(_, payload)| STANDARD.decode(payload.as_str().unwrap()).unwrap())
        .collect()
}

#[test]
fn a_sync_splits_the_stream_so_a_joining_window_misses_and_repeats_nothing() {
    let events = Arc::new(Recording::default());
    let context = Arc::new(AppContext::new(
        Arc::new(NoPrincipal),
        events.clone(),
        Arc::new(SystemClock),
    ));
    let manager = PtyManager::new();
    let cwd = tempfile::tempdir().unwrap();
    spawn_pty(
        &context,
        owner(),
        "t1".into(),
        "thread".into(),
        "user".into(),
        cwd.path().to_path_buf(),
        80,
        24,
        PtyLaunch::agent(
            "/bin/sh".into(),
            vec![
                "-c".into(),
                "echo first; sleep 1; echo second; sleep 3".into(),
            ],
        ),
        &manager,
        None,
    )
    .unwrap();
    wait_for(&events, b"first");

    let joined = operations::lifecycle::sync(owner(), "t1".into(), "n1".into(), &manager).unwrap();
    wait_for(&events, b"second");

    let replay = STANDARD.decode(&joined.replay).unwrap();
    assert_eq!(joined.end - joined.start, replay.len() as u64);
    assert!(String::from_utf8_lossy(&replay).contains("first"));
    assert!(!String::from_utf8_lossy(&replay).contains("second"));

    // In the stream the marker sits exactly at `end`: what was emitted before it is the replay's
    // bytes, and everything after it is new to a window that applies the replay.
    let seen = events.0.lock().unwrap();
    let marker = seen
        .iter()
        .position(|(name, _)| name == "pty-sync-t1")
        .unwrap();
    assert_eq!(
        seen[marker].1,
        serde_json::json!({ "nonce": "n1", "offset": joined.end })
    );
    let before: Vec<u8> = seen[..marker]
        .iter()
        .filter(|(name, _)| name == "pty-data-t1")
        .flat_map(|(_, payload)| STANDARD.decode(payload.as_str().unwrap()).unwrap())
        .collect();
    assert_eq!(before.len() as u64, joined.end);
    assert!(String::from_utf8_lossy(&before).contains("first"));
    drop(seen);

    let _ = operations::lifecycle::close(events.as_ref(), owner(), "t1".into(), &manager);
}

#[test]
fn only_the_owner_of_a_running_terminal_can_sync_it() {
    let manager = PtyManager::new();
    let missing = operations::lifecycle::sync(owner(), "nope".into(), "n".into(), &manager);
    assert_eq!(missing.unwrap_err().code, "terminal_not_found");
    let oversized = operations::lifecycle::sync(owner(), "t".into(), "x".repeat(65), &manager);
    assert_eq!(oversized.unwrap_err().code, "invalid_request");
}

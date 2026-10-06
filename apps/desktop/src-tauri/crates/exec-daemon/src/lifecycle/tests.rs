use super::*;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc,
};
use std::time::{Duration, Instant};

#[test]
fn engine_unhealthy_after_three_failed_passes_and_clears_on_a_good_one() {
    let mut health = RuntimeHealth::default();
    for now in 1..3 {
        assert!(
            health
                .record(HealthLane::Pass, Err(HealthFailure::Read), now)
                .healthy
        );
    }
    let bad = health.record(HealthLane::Pass, Err(HealthFailure::Read), 3);
    assert!(
        !bad.healthy,
        "three consecutive failed passes must expose the outage"
    );
    assert_eq!(bad.since_ms, Some(3));
    assert!(health.record(HealthLane::Pass, Ok(()), 4).healthy);
}
#[test]
fn a_live_writer_prevents_checkpoint_and_a_clean_shutdown_marker() {
    let root = tempfile::tempdir().unwrap();
    let (mut marker, previous) = ShutdownMarker::begin(root.path()).unwrap();
    assert_eq!(previous, PreviousExit::Unexpected);
    let stop = Arc::new(AtomicBool::new(false));
    let mut lanes = LaneGroup::new(stop.clone());
    let (release_tx, release_rx) = mpsc::sync_channel(1);
    let (started_tx, started_rx) = mpsc::sync_channel(1);
    lanes
        .spawn("blocked-test-writer", move || {
            started_tx.send(()).unwrap();
            let _ = release_rx.recv();
        })
        .unwrap();
    started_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    let start = Instant::now();
    let outcome = lanes.shutdown(Duration::from_millis(30));
    let allowed = outcome.is_clean();
    assert!(stop.load(Ordering::Acquire));
    assert!(start.elapsed() < Duration::from_secs(1));
    assert!(
        !marker.finish(outcome, allowed, 5).unwrap(),
        "a writer that is still live must never claim clean shutdown"
    );
    assert!(!root.path().join("execd-clean-shutdown").exists());
    release_tx.send(()).unwrap();
    assert!(lanes.shutdown(Duration::from_secs(1)).is_clean());
}

#[test]
fn exec_restarted_says_quit_or_stopped_unexpectedly_from_the_shutdown_marker() {
    let root = tempfile::tempdir().unwrap();
    let (mut marker, first) = ShutdownMarker::begin(root.path()).unwrap();
    assert_eq!(first.wording(), "stopped unexpectedly");
    assert!(!marker
        .finish(ShutdownOutcome::default(), false, 10)
        .unwrap());
    assert!(marker.finish(ShutdownOutcome::default(), true, 11).unwrap());
    let (_, clean) = ShutdownMarker::begin(root.path()).unwrap();
    assert_eq!(clean, PreviousExit::Clean { at_ms: 11 });
    assert_eq!(clean.wording(), "quit");
    let (_, crash) = ShutdownMarker::begin(root.path()).unwrap();
    assert_eq!(crash, PreviousExit::Unexpected);
}
#[test]
fn health_counts_are_bounded_and_other_successful_lanes_do_not_hide_an_outage() {
    let mut health = RuntimeHealth::default();
    for now in 0..1000 {
        health.record(HealthLane::Start0, Err(HealthFailure::Panic), now);
    }
    let still_bad = health.record(HealthLane::Pass, Ok(()), 1001);
    assert!(!still_bad.healthy);
    assert_eq!(still_bad.consecutive, [0, 3, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert!(health.record(HealthLane::Start0, Ok(()), 1002).healthy);
    for now in 1003..1005 {
        assert!(
            health
                .record(HealthLane::Pass, Err(HealthFailure::Read), now)
                .healthy
        );
    }
    assert!(health.record(HealthLane::Pass, Ok(()), 1005).healthy);
}
#[test]
fn one_durable_engine_notice_survives_run_reconciliation_and_clears_on_recovery() {
    let store = exec_domain::store::Store::open_in_memory().unwrap();
    store.lock_connection().unwrap().execute_batch("INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','test@example.test',1,1)").unwrap();
    let mut health = RuntimeHealth::default();
    health.record(HealthLane::Pass, Err(HealthFailure::Read), 1);
    health.record(HealthLane::Pass, Err(HealthFailure::Read), 2);
    let snapshot = health.record(HealthLane::Pass, Err(HealthFailure::Read), 3);
    for now in 3..10 {
        super::notices::persist_fixture(&store, "user-1", &snapshot, now).unwrap();
    }
    store
        .reconcile_notifications("user-1", "", "loops", &[], 10)
        .unwrap();
    let counts: (i64,i64)=store.lock_connection().unwrap().query_row("SELECT count(*),sum(resolved_at_ms IS NULL) FROM notifications WHERE source='loops.engine'",[],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(counts, (1, 1));
    let good = health.record(HealthLane::Pass, Ok(()), 11);
    super::notices::persist_fixture(&store, "user-1", &good, 11).unwrap();
    let open:i64=store.lock_connection().unwrap().query_row("SELECT count(*) FROM notifications WHERE source='loops.engine' AND resolved_at_ms IS NULL",[],|r|r.get(0)).unwrap();
    assert_eq!(open, 0);
}
#[test]
fn a_panicked_writer_does_not_mark_an_exit_clean() {
    let stop = Arc::new(AtomicBool::new(false));
    let mut lanes = LaneGroup::new(stop);
    lanes
        .spawn("panic-test-writer", || panic!("fixture failure"))
        .unwrap();
    let outcome = lanes.shutdown(Duration::from_secs(1));
    assert_eq!(outcome.panicked, 1);
    assert!(!outcome.is_clean());
}
#[test]
fn marker_reads_do_not_follow_symlinks_or_accept_non_private_evidence() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let root = tempfile::tempdir().unwrap();
    let external = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(external.path(), "exec-clean-v1:9").unwrap();
    symlink(external.path(), root.path().join("execd-clean-shutdown")).unwrap();
    assert_eq!(
        ShutdownMarker::begin(root.path()).unwrap().1,
        PreviousExit::Unexpected
    );
    assert_eq!(
        std::fs::read_to_string(external.path()).unwrap(),
        "exec-clean-v1:9"
    );
    let path = root.path().join("execd-clean-shutdown");
    std::fs::write(&path, "exec-clean-v1:9").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(
        ShutdownMarker::begin(root.path()).unwrap().1,
        PreviousExit::Unexpected
    );
}

#[derive(Default)]
struct RecordingEvents(std::sync::Mutex<Vec<(String, serde_json::Value)>>);
impl exec_domain::event_sink::EventSink for RecordingEvents {
    fn publish(
        &self,
        _: exec_domain::event_sink::EventScope,
        event: &str,
        payload: serde_json::Value,
    ) {
        self.0.lock().unwrap().push((event.into(), payload));
    }
}
#[test]
fn a_database_outage_announces_once_and_recreates_one_resolved_notice_when_storage_recovers() {
    let store = Arc::new(exec_domain::store::Store::open_in_memory().unwrap());
    store.lock_connection().unwrap().execute_batch("INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','test@example.test',1,1); CREATE TRIGGER no_notice BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT,'fixture storage unavailable'); END").unwrap();
    let accounts = crate::accounts::AccountAuthority::fixture(store.clone());
    accounts.attest_fixture(Some("user-1"));
    let events = Arc::new(RecordingEvents::default());
    let reporter = HealthReporter::new(store.clone(), events.clone(), accounts);
    for now in 1..6 {
        reporter.record(HealthLane::Pass, Err(HealthFailure::Read), now);
    }
    let bad_events = events
        .0
        .lock()
        .unwrap()
        .iter()
        .filter(|(name, payload)| {
            name == "exec://loop-engine-health" && payload["healthy"] == false
        })
        .count();
    assert_eq!(bad_events, 1);
    store
        .lock_connection()
        .unwrap()
        .execute_batch("DROP TRIGGER no_notice")
        .unwrap();
    reporter.record(HealthLane::Pass, Ok(()), 6);
    let count:(i64,i64)=store.lock_connection().unwrap().query_row("SELECT count(*),sum(resolved_at_ms IS NOT NULL) FROM notifications WHERE source='loops.engine'",[],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(count, (1, 1));
    let good_events = events
        .0
        .lock()
        .unwrap()
        .iter()
        .filter(|(name, payload)| name == "exec://loop-engine-health" && payload["healthy"] == true)
        .count();
    assert_eq!(good_events, 2); // Initial healthy picture and first recovered pass.
}

#[test]
fn shutdown_waits_once_for_all_lanes_and_spawn_capacity_is_bounded() {
    let stop = Arc::new(AtomicBool::new(false));
    let mut lanes = LaneGroup::new(stop);
    let mut releases = Vec::new();
    let (started_tx, started_rx) = mpsc::sync_channel(8);
    for index in 0..8 {
        let (release_tx, release_rx) = mpsc::sync_channel(1);
        let ready = started_tx.clone();
        lanes
            .spawn(&format!("bounded-lane-{index}"), move || {
                ready.send(()).unwrap();
                let _ = release_rx.recv();
            })
            .unwrap();
        releases.push(release_tx);
    }
    assert!(lanes.spawn("too-many", || {}).is_err());
    for _ in 0..8 {
        started_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    }
    let start = Instant::now();
    let outcome = lanes.shutdown(Duration::from_millis(30));
    assert_eq!(outcome.pending, 8);
    assert!(start.elapsed() < Duration::from_millis(150));
    assert!(lanes.spawn("after-stop", || {}).is_err());
    for release in releases {
        release.send(()).unwrap();
    }
    assert_eq!(lanes.shutdown(Duration::from_secs(1)).joined, 8);
}

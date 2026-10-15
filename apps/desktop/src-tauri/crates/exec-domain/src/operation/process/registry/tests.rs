use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};

use super::*;

struct Fixture(Child);
impl Fixture {
    fn new() -> Self {
        Self(
            Command::new("/usr/bin/true")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .process_group(0)
                .spawn()
                .unwrap(),
        )
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        // This test owns the actual unreaped Child, with no synthetic OS signals.
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn a_guard_retired_during_observation_cannot_receive_the_later_snapshot_signal() {
    let fixture = Fixture::new();
    let pid = fixture.0.id();
    let registry = ChildProcessRegistry::new();
    let guard = Mutex::new(Some(registry.track_group(pid)));
    let signals = Mutex::new(Vec::new());
    let count = registry.terminate_all_with(
        Duration::ZERO,
        |id, force| signals.lock().unwrap().push((id, force)),
        |id| {
            assert_eq!(id, pid);
            // Simulate the owner disarming while the stale snapshot is observed.
            guard.lock().unwrap().take();
            true
        },
    );
    assert_eq!(count, 1, "the public snapshot count remains unchanged");
    assert_eq!(*signals.lock().unwrap(), vec![(pid, false)]);
    assert_eq!(registry.live_group_count(), 0);
}

#[test]
fn a_still_tracked_group_keeps_existing_term_then_kill_order_and_count() {
    let fixture = Fixture::new();
    let pid = fixture.0.id();
    let registry = ChildProcessRegistry::new();
    let _guard = registry.track_group(pid);
    let signals = Mutex::new(Vec::new());
    let count = registry.terminate_all_with(
        Duration::ZERO,
        |id, force| signals.lock().unwrap().push((id, force)),
        |_| true,
    );
    assert_eq!(count, 1);
    assert_eq!(*signals.lock().unwrap(), vec![(pid, false), (pid, true)]);
}

#[test]
fn an_empty_registry_does_not_invoke_either_os_boundary() {
    let registry = ChildProcessRegistry::new();
    assert_eq!(
        registry.terminate_all_with(
            Duration::ZERO,
            |_, _| panic!("unexpected signal"),
            |_| panic!("unexpected observation")
        ),
        0
    );
}

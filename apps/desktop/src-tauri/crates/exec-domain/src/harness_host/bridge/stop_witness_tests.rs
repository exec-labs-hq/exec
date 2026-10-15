//! Owning tests for the Host-epoch physical stop witness (contracts 12.4.2).
//!
//! Two layers, real owners only: the witness semantics (a Mutex and a Condvar, no stand-in) and the
//! three mark sites with a REAL child in its own process group. A wait ERROR is induced with a real
//! syscall (`waitpid` behind std's back), never with a fake process owner or a manual mark.
//! `process_reaped` is the group LEADER's reap; no descendant fact is asserted.
//! Not covered, by name: the writer-watchdog takeover shares the same `kill_tree` result and mark but has
//! no owning fixture for a genuinely stalled writer.
use super::*;
use std::process::{Command, Stdio};

#[test]
fn acknowledged_requires_both_facts_in_either_order() {
    let a = StopWitness::new();
    assert_eq!(a.proof(), StopProof::Pending(StopFacts::default()));
    a.mark_process_reaped();
    assert_eq!(
        a.proof(),
        StopProof::Pending(StopFacts {
            process_reaped: true,
            reader_cleaned: false
        }),
        "a reaped leader alone is not an acknowledgement"
    );
    a.mark_reader_cleaned();
    assert_eq!(a.proof(), StopProof::Acknowledged);
    let b = StopWitness::new();
    b.mark_reader_cleaned();
    assert_eq!(
        b.proof(),
        StopProof::Pending(StopFacts {
            process_reaped: false,
            reader_cleaned: true
        }),
        "reader cleanup alone (all wait_for_disconnect proves) is not an acknowledgement"
    );
    b.mark_process_reaped();
    assert_eq!(b.proof(), StopProof::Acknowledged);
}

#[test]
fn marks_are_idempotent_and_never_regress() {
    let witness = StopWitness::new();
    for _ in 0..3 {
        witness.mark_process_reaped();
        witness.mark_reader_cleaned();
    }
    assert_eq!(witness.proof(), StopProof::Acknowledged);
}

#[test]
fn a_bounded_wait_times_out_pending_and_a_later_retry_can_still_succeed() {
    let witness = StopWitness::new();
    witness.mark_reader_cleaned();
    let started = Instant::now();
    let proof = witness.wait_acknowledged(Duration::from_millis(100));
    assert!(started.elapsed() >= Duration::from_millis(90));
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(
        proof,
        StopProof::Pending(StopFacts {
            process_reaped: false,
            reader_cleaned: true
        })
    );
    witness.mark_process_reaped();
    assert_eq!(
        witness.wait_acknowledged(Duration::from_millis(10)),
        StopProof::Acknowledged
    );
}

#[test]
fn a_waiter_wakes_when_the_second_fact_arrives_from_another_thread() {
    let witness = StopWitness::new();
    witness.mark_reader_cleaned();
    let marker = witness.clone();
    let handle = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(50));
        marker.mark_process_reaped();
    });
    assert_eq!(
        witness.wait_acknowledged(Duration::from_secs(10)),
        StopProof::Acknowledged
    );
    handle.join().unwrap();
}

#[test]
fn a_poisoned_witness_still_answers_instead_of_panicking() {
    let witness = StopWitness::new();
    let poisoner = witness.clone();
    let _ = std::thread::spawn(move || {
        let _held = poisoner.facts.lock().unwrap();
        panic!("poison the witness on purpose");
    })
    .join();
    witness.mark_process_reaped();
    assert_eq!(
        witness.proof(),
        StopProof::Pending(StopFacts {
            process_reaped: true,
            reader_cleaned: false
        })
    );
}

/// Owns the real child until the code under test takes it; whatever is left is stopped on drop.
#[cfg(unix)]
struct ChildOwner {
    child: Option<Child>,
    shared: Option<Arc<Shared>>,
}

#[cfg(unix)]
impl ChildOwner {
    fn spawn() -> Self {
        use crate::common::bounded_command::isolate_process_group;
        let mut command = Command::new("/bin/sleep");
        command
            .arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        isolate_process_group(&mut command);
        Self {
            child: Some(command.spawn().unwrap()),
            shared: None,
        }
    }

    fn pid(&self) -> i32 {
        self.child.as_ref().unwrap().id() as i32
    }

    fn give_to(&mut self, shared: &Arc<Shared>) {
        *shared.child.lock().unwrap() = self.child.take();
        self.shared = Some(shared.clone());
    }

    /// Reap the child behind std's back so a later `Child::wait` fails with a genuine ECHILD.
    fn steal_wait(&self) {
        unsafe {
            libc::kill(self.pid(), libc::SIGKILL);
            let mut status = 0;
            assert_eq!(libc::waitpid(self.pid(), &mut status, 0), self.pid());
        }
    }
}

#[cfg(unix)]
impl Drop for ChildOwner {
    fn drop(&mut self) {
        let mut leftover = self.child.take().or_else(|| {
            self.shared
                .as_ref()
                .and_then(|shared| shared.child.lock().unwrap().take())
        });
        if let Some(child) = leftover.as_mut() {
            let _ = crate::common::bounded_command::stop_process_group(child);
        }
    }
}

#[cfg(unix)]
#[test]
fn kill_tree_reports_a_reap_and_still_kills_the_whole_group() {
    let mut owner = ChildOwner::spawn();
    let pid = owner.pid();
    let mut child = owner.child.take().unwrap();
    assert!(kill_tree(&mut child));
    assert_eq!(
        unsafe { libc::kill(pid, 0) },
        -1,
        "the leader is gone (ESRCH)"
    );
}

#[cfg(unix)]
#[test]
fn kill_tree_reports_false_when_wait_fails_and_never_claims_a_reap() {
    let mut owner = ChildOwner::spawn();
    owner.steal_wait();
    let mut child = owner.child.take().unwrap();
    assert!(
        !kill_tree(&mut child),
        "wait returned Err: uncertain, not reaped"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn fail_epoch_marks_the_leader_only_after_a_successful_wait() {
    let shared = shared_with(Arc::new(RecordingObserver::default()));
    let mut owner = ChildOwner::spawn();
    owner.give_to(&shared);
    assert!(!shared.fail_epoch("unattributable_frame"));
    assert_eq!(
        shared.stop.proof(),
        StopProof::Pending(StopFacts {
            process_reaped: true,
            reader_cleaned: false
        }),
        "no reader ran, so reader cleanup stays a separate fact"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn fail_epoch_with_a_failing_wait_leaves_both_facts_pending() {
    let shared = shared_with(Arc::new(RecordingObserver::default()));
    let mut owner = ChildOwner::spawn();
    owner.steal_wait();
    owner.give_to(&shared);
    assert!(!shared.fail_epoch("unattributable_frame"));
    assert_eq!(
        shared.stop.proof(),
        StopProof::Pending(StopFacts::default())
    );
}

#[cfg(unix)]
#[tokio::test]
async fn shutdown_marks_the_leader_through_the_kill_path_for_a_child_that_ignores_the_frame() {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer);
    let mut owner = ChildOwner::spawn();
    owner.give_to(&shared);
    let bridge = HarnessHostBridge {
        shared: shared.clone(),
    };
    let stopped = tokio::task::spawn_blocking(move || {
        bridge.shutdown();
        bridge
    })
    .await
    .unwrap();
    assert!(stopped.shared.child.lock().unwrap().is_none());
    assert_eq!(
        stopped.shared.stop.proof(),
        StopProof::Pending(StopFacts {
            process_reaped: true,
            reader_cleaned: false
        })
    );
}

#[tokio::test]
async fn the_reader_marks_cleanup_after_the_observer_disconnect_and_never_marks_the_process() {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer.clone());
    epoch_recovery_tests::spawn_ended_reader(shared.clone()).await;
    tokio::time::timeout(Duration::from_secs(2), async {
        while shared.stop.proof() == StopProof::Pending(StopFacts::default()) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(observer.disconnects.load(Ordering::SeqCst), 1);
    assert_eq!(
        shared.stop.proof(),
        StopProof::Pending(StopFacts {
            process_reaped: false,
            reader_cleaned: true
        }),
        "EOF alone never reaps"
    );
}

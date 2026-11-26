use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::cancel::CancelToken;
use super::registry::{JobRegistry, KeepAwakeBackend, KeepAwakeCounter, RegistryError};
use super::state::{
    read_state_file, write_state_file, JobErrorCode, JobState, PersistedJobState, STATE_FILE_NAME,
};

#[derive(Default)]
struct FakeKeepAwake {
    calls: Mutex<Vec<bool>>,
}

impl FakeKeepAwake {
    fn history(&self) -> Vec<bool> {
        self.calls.lock().unwrap().clone()
    }
}

impl KeepAwakeBackend for FakeKeepAwake {
    fn set(&self, active: bool) -> bool {
        self.calls.lock().unwrap().push(active);
        active
    }
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "exec-video-job-{label}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&path).expect("create temp dir");
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn state_machine_table_and_state_json_persistence() {
    let mut s = JobState::Idle;
    for next in [
        JobState::Preparing,
        JobState::Capturing,
        JobState::Encoding,
        JobState::Verifying,
        JobState::Saving,
        JobState::Done,
    ] {
        s.transition(next).expect("valid forward transition");
    }
    assert!(s.is_terminal());
    assert!(s.transition(JobState::Cancelling).is_err());
    assert!(s
        .transition(JobState::Failed(JobErrorCode::Internal))
        .is_err());

    let mut no_motion = JobState::Idle;
    no_motion.transition(JobState::Preparing).unwrap();
    no_motion.transition(JobState::Encoding).unwrap();
    no_motion.transition(JobState::Cancelling).unwrap();
    assert!(no_motion.transition(JobState::Done).is_err());
    no_motion.transition(JobState::Cancelled).unwrap();
    assert!(no_motion.is_terminal());

    let mut bad = JobState::Idle;
    assert!(bad.transition(JobState::Encoding).is_err());
    bad.transition(JobState::Failed(JobErrorCode::DiskFull))
        .unwrap();
    assert!(bad.transition(JobState::Preparing).is_err());

    let dir = TempDir::new("state-file");
    let persisted = PersistedJobState::new("job-1".into(), JobState::Encoding, Some(4242));
    write_state_file(&dir.0, &persisted).expect("write state.json");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(dir.0.join(STATE_FILE_NAME))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);
    }
    let loaded = read_state_file(&dir.0).expect("read state.json");
    assert_eq!(loaded, persisted);
}

#[test]
fn one_heavy_job_rule_enforced_and_released_on_drop_or_panic() {
    let awake = Arc::new(FakeKeepAwake::default());
    let registry = JobRegistry::new(awake.clone());

    let guard1 = registry.start_heavy("export-1").expect("first heavy job");
    assert!(registry.has_active_heavy());
    assert_eq!(awake.history(), vec![true]);
    assert_eq!(
        registry.start_heavy("export-2").err(),
        Some(RegistryError::Busy)
    );
    assert_eq!(
        registry.start_heavy("../bad").err(),
        Some(RegistryError::InvalidJobId)
    );

    guard1.transition(JobState::Preparing).unwrap();
    guard1.set_progress(40);
    assert_eq!(registry.status("export-1").unwrap().pct, 40);
    guard1
        .finish(JobState::Failed(JobErrorCode::Cancelled))
        .unwrap();

    assert!(!registry.has_active_heavy());
    assert_eq!(awake.history(), vec![true, false]);

    let reg_for_panic = registry.clone();
    let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
        let _guard2 = reg_for_panic.start_heavy("export-2").expect("second job");
        panic!("simulated job crash");
    }));
    assert!(panicked.is_err());
    assert!(!registry.has_active_heavy());
    assert_eq!(awake.history(), vec![true, false, true, false]);
    assert_eq!(
        registry.status("export-2").unwrap().state,
        JobState::Failed(JobErrorCode::Internal)
    );

    let _guard3 = registry.start_heavy("export-3").expect("slot freed");
}

#[test]
fn keep_awake_refcount_calls_backend_only_on_zero_boundary() {
    let awake = Arc::new(FakeKeepAwake::default());
    let counter = KeepAwakeCounter::new(awake.clone());
    assert_eq!(counter.active_count(), 0);

    let g1 = counter.acquire();
    assert_eq!(counter.active_count(), 1);
    assert_eq!(awake.history(), vec![true]);

    let g2 = counter.acquire();
    assert_eq!(counter.active_count(), 2);
    assert_eq!(awake.history(), vec![true]);

    drop(g1);
    assert_eq!(counter.active_count(), 1);
    assert_eq!(awake.history(), vec![true]);

    drop(g2);
    assert_eq!(counter.active_count(), 0);
    assert_eq!(awake.history(), vec![true, false]);

    let c2 = counter.clone();
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
        let _g3 = c2.acquire();
        panic!("unwind drops keep-awake guard");
    }));
    assert_eq!(counter.active_count(), 0);
    assert_eq!(awake.history(), vec![true, false, true, false]);
}

#[tokio::test]
async fn cancel_token_and_registry_cancel_work_before_and_during_wait() {
    let token = CancelToken::new();
    token.cancel();
    assert!(token.is_cancelled());
    tokio::time::timeout(Duration::from_millis(100), token.cancelled())
        .await
        .expect("already-cancelled token resolves immediately");

    let awake = Arc::new(FakeKeepAwake::default());
    let registry = JobRegistry::new(awake);
    let guard = registry.start_heavy("export-cancel").unwrap();
    guard.transition(JobState::Preparing).unwrap();
    let job_token = guard.cancel_token();
    let waiter = tokio::spawn(async move {
        job_token.cancelled().await;
    });
    registry.cancel("export-cancel").unwrap();
    tokio::time::timeout(Duration::from_millis(200), waiter)
        .await
        .expect("cancel wakes waiter")
        .unwrap();
    assert_eq!(guard.state(), JobState::Cancelling);
}

#[test]
fn error_copy_has_no_forbidden_jargon_or_em_dashes() {
    let forbidden = [
        "sidecar",
        "local service",
        "handshake",
        "transport",
        "rejected",
        "bridge",
    ];
    let codes = [
        JobErrorCode::Busy,
        JobErrorCode::AgentBusy,
        JobErrorCode::InvalidRequest,
        JobErrorCode::PathDenied,
        JobErrorCode::UnsupportedFormat,
        JobErrorCode::NoVideoTrack,
        JobErrorCode::CorruptMedia,
        JobErrorCode::DiskFull,
        JobErrorCode::NotEnoughMemory,
        JobErrorCode::WebkitFailed,
        JobErrorCode::ExportFailed,
        JobErrorCode::Cancelled,
        JobErrorCode::Timeout,
        JobErrorCode::Internal,
    ];
    for code in codes {
        let msg = code.user_message();
        assert!(!msg.contains('\u{2014}'), "em dash in {code:?}: {msg}");
        let lower = msg.to_ascii_lowercase();
        for term in forbidden {
            assert!(
                !lower.contains(term),
                "forbidden '{term}' in {code:?}: {msg}"
            );
        }
    }
}

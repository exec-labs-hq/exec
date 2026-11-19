use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};

use super::reaper::reap_stale_job_dirs;
use super::state::{write_state_file, JobState, PersistedJobState, STATE_FILE_NAME};
use crate::studio::video::video_tmp_root;

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "exec-video-reaper-{label}-{}-{}",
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
fn reaper_removes_stale_dirs_and_spares_live_and_symlinks() {
    let app_data = TempDir::new("reaper");
    let empty_report = reap_stale_job_dirs(&app_data.0);
    assert_eq!(empty_report.removed, 0);
    assert!(!video_tmp_root(&app_data.0).exists());

    let tmp_root = video_tmp_root(&app_data.0);
    let dead_state_dir = tmp_root.join("stale-dead-state");
    let dead_pid_dir = tmp_root.join("stale-dead-pid");
    let empty_orphan_dir = tmp_root.join("stale-no-state");
    let corrupt_dir = tmp_root.join("stale-corrupt");
    let live_dir = tmp_root.join("live-child");
    let outside_target = app_data.0.join("outside-target");
    for d in [
        &dead_state_dir,
        &dead_pid_dir,
        &empty_orphan_dir,
        &corrupt_dir,
        &live_dir,
        &outside_target,
    ] {
        fs::create_dir_all(d).unwrap();
    }

    let mut exited = Command::new("/usr/bin/true")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let dead_pid = exited.id();
    let _ = exited.wait();

    let mut sleeper = Command::new("/bin/sleep")
        .arg("15")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let live_pid = sleeper.id();

    let dead_state = PersistedJobState {
        v: 1,
        job_id: "stale-dead-state".into(),
        state: JobState::Encoding,
        owner_pid: dead_pid,
        child_pid: Some(dead_pid),
        updated_at_ms: 1,
    };
    write_state_file(&dead_state_dir, &dead_state).unwrap();
    fs::write(dead_pid_dir.join("pid"), format!("{dead_pid}\n")).unwrap();
    fs::write(corrupt_dir.join(STATE_FILE_NAME), "{not-json").unwrap();
    let live_state = PersistedJobState {
        v: 1,
        job_id: "live-child".into(),
        state: JobState::Encoding,
        owner_pid: dead_pid,
        child_pid: Some(live_pid),
        updated_at_ms: 1,
    };
    write_state_file(&live_dir, &live_state).unwrap();

    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside_target, tmp_root.join("escape-link")).unwrap();

    let report = reap_stale_job_dirs(&app_data.0);
    let _ = sleeper.kill();
    let _ = sleeper.wait();

    assert_eq!(report.removed, 4);
    assert_eq!(report.skipped_live, 1);
    assert!(!dead_state_dir.exists());
    assert!(!dead_pid_dir.exists());
    assert!(!empty_orphan_dir.exists());
    assert!(!corrupt_dir.exists());
    assert!(live_dir.exists());
    assert!(outside_target.exists());
}

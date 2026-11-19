//! Startup-only reaper for stale `app_data/video-tmp/*` job directories.

use std::fs::{self, OpenOptions};
use std::io::Read;
use std::path::Path;

use super::cancel::pid_is_alive;
use super::state::read_state_file;
use crate::studio::video::video_tmp_root;

const MAX_PID_FILE_BYTES: usize = 64;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ReapReport {
    pub removed: usize,
    pub skipped_live: usize,
    pub skipped_non_dir: usize,
    pub errors: usize,
}

/// Runs once at app start. Never creates `video-tmp`, never follows symlinks,
/// and never spawns a background timer or polling loop.
pub fn reap_stale_job_dirs(app_data_dir: &Path) -> ReapReport {
    let root = video_tmp_root(app_data_dir);
    let Ok(meta) = fs::symlink_metadata(&root) else {
        return ReapReport::default();
    };
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return ReapReport::default();
    }
    let Ok(entries) = fs::read_dir(&root) else {
        return ReapReport::default();
    };
    let mut report = ReapReport::default();
    for entry in entries {
        let Ok(entry) = entry else {
            report.errors += 1;
            continue;
        };
        let Ok(file_type) = entry.file_type() else {
            report.errors += 1;
            continue;
        };
        if file_type.is_symlink() || !file_type.is_dir() {
            report.skipped_non_dir += 1;
            continue;
        }
        let path = entry.path();
        if job_dir_has_live_process(&path) {
            report.skipped_live += 1;
            continue;
        }
        match fs::remove_dir_all(&path) {
            Ok(()) => report.removed += 1,
            Err(_) => report.errors += 1,
        }
    }
    report
}

fn job_dir_has_live_process(job_dir: &Path) -> bool {
    if let Ok(state) = read_state_file(job_dir) {
        let child_live = state.child_pid.is_some_and(pid_is_alive);
        let owner_live = state.owner_pid > 0 && pid_is_alive(state.owner_pid);
        return child_live || owner_live;
    }
    if let Some(pid) = read_pid_file(&job_dir.join("pid")) {
        return pid_is_alive(pid);
    }
    false
}

fn read_pid_file(path: &Path) -> Option<u32> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let file = options.open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::with_capacity(32);
    file.take(MAX_PID_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > MAX_PID_FILE_BYTES {
        return None;
    }
    std::str::from_utf8(&bytes).ok()?.trim().parse::<u32>().ok()
}

//! Startup-only reaper for stale `app_data/video-tmp/*` job directories.

use std::fs::{self, OpenOptions};
use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;

use super::cancel::pid_is_alive;
use super::state::{read_state_file, STATE_FILE_NAME};
use crate::studio::video::video_tmp_root;

const MAX_PID_FILE_BYTES: usize = 64;
const MIN_PLAUSIBLE_EPOCH_MS: u64 = 1_000_000_000_000;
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

#[cfg(target_os = "macos")]
pub(crate) fn pid_start_tvsec(pid: u32) -> Option<u64> {
    if pid == 0 {
        return None;
    }
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of_val(&info) as i32;
    // SAFETY: `proc_pidinfo` writes at most `size` bytes into `info`.
    let received = unsafe {
        libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTBSDINFO,
            0,
            (&mut info as *mut libc::proc_bsdinfo).cast(),
            size,
        )
    };
    (received == size && info.pbi_pid == pid && info.pbi_status != libc::SZOMB)
        .then_some(info.pbi_start_tvsec)
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn pid_start_tvsec(pid: u32) -> Option<u64> {
    pid_is_alive(pid).then_some(0)
}

fn file_mtime_sec(path: &Path) -> Option<u64> {
    path.symlink_metadata()
        .ok()?
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_secs())
}

fn verified_pid_is_live(
    pid: u32,
    recorded_start_tvsec: Option<u64>,
    reference_sec: Option<u64>,
) -> bool {
    if pid == 0 {
        return false;
    }
    if pid == std::process::id() {
        return match recorded_start_tvsec {
            Some(expected) => pid_start_tvsec(pid) == Some(expected),
            None => true,
        };
    }
    if !pid_is_alive(pid) {
        return false;
    }
    let Some(actual_start) = pid_start_tvsec(pid) else {
        return false;
    };
    if let Some(expected) = recorded_start_tvsec {
        return actual_start == expected;
    }
    #[cfg(target_os = "macos")]
    if let Some(ref_sec) = reference_sec {
        return actual_start <= ref_sec.saturating_add(1);
    }
    let _ = reference_sec;
    true
}

fn job_dir_has_live_process(job_dir: &Path) -> bool {
    let state_path = job_dir.join(STATE_FILE_NAME);
    if let Ok(state) = read_state_file(job_dir) {
        let ref_sec = if state.updated_at_ms >= MIN_PLAUSIBLE_EPOCH_MS {
            Some(state.updated_at_ms / 1000)
        } else {
            file_mtime_sec(&state_path)
        };
        let child_live = state
            .child_pid
            .is_some_and(|pid| verified_pid_is_live(pid, state.child_start_tvsec, ref_sec));
        let owner_live = verified_pid_is_live(state.owner_pid, state.owner_start_tvsec, ref_sec);
        return child_live || owner_live;
    }
    let pid_path = job_dir.join("pid");
    if let Some(pid) = read_pid_file(&pid_path) {
        return verified_pid_is_live(pid, None, file_mtime_sec(&pid_path));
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

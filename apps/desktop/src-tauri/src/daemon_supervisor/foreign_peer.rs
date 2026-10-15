//! A development or QA launch owns its engine: it must never adopt one that a different build left running.
//!
//! The engine handshake only compares the protocol version, which changes with the protocol schema and not
//! with the engine's code. An engine registered with launchd by an older packaged build (`KeepAlive`, same
//! data root and socket) therefore passes the handshake and is silently reused, so a rebuilt engine - new
//! skills, new MCP tools - never starts. Identity is checked by executable instead: the process listening on
//! the socket must be the binary this launch would spawn.
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;

use super::{daemon_binary, engine_unavailable, CONNECT_RETRY};

const EVICT_TIMEOUT: Duration = Duration::from_secs(5);

/// Stops the engine on `socket` when it is not the binary this launch would run. A missing engine, or one
/// that is already ours, is left alone.
pub(super) fn evict_foreign_engine(socket: &Path) -> Result<(), ServiceError> {
    let Some(pid) = peer_pid(socket) else {
        return Ok(());
    };
    let ours = daemon_binary()?;
    if !is_foreign(executable_of(pid).as_deref(), &ours) {
        return Ok(());
    }
    stop(pid);
    let deadline = Instant::now() + EVICT_TIMEOUT;
    while Instant::now() < deadline {
        if peer_pid(socket) != Some(pid) {
            return Ok(());
        }
        thread::sleep(CONNECT_RETRY);
    }
    Err(engine_unavailable())
}

/// An unreadable executable counts as foreign: it cannot be proven to be ours.
fn is_foreign(peer: Option<&Path>, ours: &Path) -> bool {
    match (peer, ours.canonicalize()) {
        (Some(peer), Ok(ours)) => peer.canonicalize().map_or(true, |peer| peer != ours),
        _ => true,
    }
}

/// launchd restarts a `KeepAlive` job that is merely killed, so a job is unloaded; any other process is
/// asked to exit.
fn stop(pid: libc::pid_t) {
    if let Some(label) = launchd_label(pid) {
        let target = format!("gui/{}/{label}", unsafe { libc::geteuid() });
        let _ = Command::new("/bin/launchctl")
            .args(["bootout", &target])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    } else {
        unsafe {
            let _ = libc::kill(pid, libc::SIGTERM);
        }
    }
}

/// The label of the launchd job running `pid`, from `launchctl list` rows of `PID Status Label`.
fn launchd_label(pid: libc::pid_t) -> Option<String> {
    let listing = Command::new("/bin/launchctl")
        .arg("list")
        .stderr(Stdio::null())
        .output()
        .ok()?;
    label_in(&String::from_utf8_lossy(&listing.stdout), pid)
}

fn label_in(listing: &str, pid: libc::pid_t) -> Option<String> {
    listing.lines().find_map(|line| {
        let mut columns = line.split_whitespace();
        let (row_pid, _status, label) = (columns.next()?, columns.next()?, columns.next()?);
        (row_pid.parse::<libc::pid_t>().ok()? == pid).then(|| label.to_owned())
    })
}

#[cfg(target_os = "macos")]
fn peer_pid(socket: &Path) -> Option<libc::pid_t> {
    use std::os::fd::AsRawFd;
    let stream = std::os::unix::net::UnixStream::connect(socket).ok()?;
    let mut pid: libc::pid_t = 0;
    let mut length = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
    // SAFETY: `pid` and `length` outlive the call and describe a `pid_t`, the value LOCAL_PEERPID writes.
    let status = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            0,
            libc::LOCAL_PEERPID,
            (&mut pid as *mut libc::pid_t).cast(),
            &mut length,
        )
    };
    (status == 0 && pid > 0).then_some(pid)
}

#[cfg(not(target_os = "macos"))]
fn peer_pid(_socket: &Path) -> Option<libc::pid_t> {
    None
}

#[cfg(target_os = "macos")]
fn executable_of(pid: libc::pid_t) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    let mut buffer = vec![0u8; 4096];
    // SAFETY: the buffer is writable for its stated length.
    let length =
        unsafe { libc::proc_pidpath(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
    (length > 0).then(|| PathBuf::from(std::ffi::OsStr::from_bytes(&buffer[..length as usize])))
}

#[cfg(not(target_os = "macos"))]
fn executable_of(_pid: libc::pid_t) -> Option<PathBuf> {
    None
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn the_process_listening_on_a_socket_is_identified_by_pid_and_executable() {
        // A short path: a unix socket path is limited to about 100 bytes.
        let directory = PathBuf::from(format!("/tmp/exec-peer-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let socket = directory.join("e.sock");
        let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let pid = peer_pid(&socket).expect("the listener's pid");
        assert_eq!(pid as u32, std::process::id());
        let executable = executable_of(pid).expect("its executable");
        assert_eq!(
            executable.canonicalize().unwrap(),
            std::env::current_exe().unwrap().canonicalize().unwrap()
        );
        assert_eq!(peer_pid(&directory.join("none.sock")), None);
        std::fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn only_the_exact_binary_this_launch_would_run_is_ours() {
        let current = std::env::current_exe().unwrap();
        assert!(!is_foreign(Some(&current), &current));
        assert!(is_foreign(Some(Path::new("/old/Exec.app/execd")), &current));
        assert!(is_foreign(None, &current));
    }

    #[test]
    fn a_launchd_job_is_found_by_the_pid_it_runs() {
        let listing = "PID\tStatus\tLabel\n-\t0\tcom.apple.x\n60348\t0\tcom.exec.app.execd.7e95\n";
        assert_eq!(
            label_in(listing, 60348).as_deref(),
            Some("com.exec.app.execd.7e95")
        );
        assert_eq!(label_in(listing, 1), None);
    }
}

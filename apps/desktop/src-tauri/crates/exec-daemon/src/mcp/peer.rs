//! The OS user on the other end of a Unix socket.

use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};

/// The executable and immediate parent come from the OS, never from the hello or argv.
pub(super) fn relay_parent(stream: &UnixStream, relay: &Path) -> Option<u32> {
    let pid = peer_pid(stream)?;
    let (parent, executable) = process_identity(pid)?;
    (executable.canonicalize().ok()? == relay.canonicalize().ok()?).then_some(parent)
}

#[cfg(target_os = "macos")]
fn peer_pid(stream: &UnixStream) -> Option<u32> {
    let mut pid: libc::pid_t = 0;
    let mut length = std::mem::size_of_val(&pid) as libc::socklen_t;
    // SAFETY: both output buffers are live with exactly the sizes supplied.
    let status = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_LOCAL,
            libc::LOCAL_PEERPID,
            (&mut pid as *mut libc::pid_t).cast(),
            &mut length,
        )
    };
    (status == 0 && pid > 0 && length as usize == std::mem::size_of_val(&pid)).then_some(pid as u32)
}

#[cfg(target_os = "macos")]
fn process_identity(pid: u32) -> Option<(u32, PathBuf)> {
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of_val(&info) as i32;
    // SAFETY: proc_pidinfo writes only the live, correctly sized output struct.
    let received = unsafe {
        libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTBSDINFO,
            0,
            (&mut info as *mut libc::proc_bsdinfo).cast(),
            size,
        )
    };
    if received != size || info.pbi_pid != pid {
        return None;
    }
    let mut path = [0_u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: the output buffer is live and has the size given to the OS.
    let length =
        unsafe { libc::proc_pidpath(pid as i32, path.as_mut_ptr().cast(), path.len() as u32) };
    if length <= 0 {
        return None;
    }
    use std::os::unix::ffi::OsStringExt;
    let length = path.iter().position(|byte| *byte == 0)?;
    Some((
        info.pbi_ppid,
        std::ffi::OsString::from_vec(path[..length].to_vec()).into(),
    ))
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn peer_pid(stream: &UnixStream) -> Option<u32> {
    let mut credentials: libc::ucred = unsafe { std::mem::zeroed() };
    let mut length = std::mem::size_of_val(&credentials) as libc::socklen_t;
    // SAFETY: the output credentials and length locals have the declared sizes.
    let status = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&mut credentials as *mut libc::ucred).cast(),
            &mut length,
        )
    };
    (status == 0 && credentials.pid > 0).then_some(credentials.pid as u32)
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn process_identity(pid: u32) -> Option<(u32, PathBuf)> {
    let status = std::fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
    let parent = status
        .lines()
        .find_map(|line| line.strip_prefix("PPid:"))?
        .trim()
        .parse()
        .ok()?;
    Some((parent, std::fs::read_link(format!("/proc/{pid}/exe")).ok()?))
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "android")))]
fn peer_pid(_: &UnixStream) -> Option<u32> {
    None
}
#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "android")))]
fn process_identity(_: u32) -> Option<(u32, PathBuf)> {
    None
}

/// Whether the peer runs as the same user as this process. The socket file
/// is already 0600; this also refuses a descriptor passed across users.
pub(super) fn is_same_user(stream: &UnixStream) -> bool {
    // SAFETY: geteuid has no preconditions and cannot fail.
    let own = unsafe { libc::geteuid() };
    peer_uid(stream).is_ok_and(|peer| peer == own)
}

#[cfg(any(
    target_os = "macos",
    target_os = "ios",
    target_os = "freebsd",
    target_os = "openbsd"
))]
fn peer_uid(stream: &UnixStream) -> io::Result<libc::uid_t> {
    let mut uid: libc::uid_t = 0;
    let mut gid: libc::gid_t = 0;
    // SAFETY: the descriptor is open for the borrow's lifetime, and both out
    // pointers reference live, correctly typed locals.
    let result = unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) };
    if result == 0 {
        Ok(uid)
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn peer_uid(stream: &UnixStream) -> io::Result<libc::uid_t> {
    let mut credentials = libc::ucred {
        pid: 0,
        uid: 0,
        gid: 0,
    };
    let mut length = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    // SAFETY: the descriptor is open for the borrow's lifetime; the out buffer
    // is a live `ucred` and `length` holds its exact size, as SO_PEERCRED requires.
    let result = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&mut credentials as *mut libc::ucred).cast(),
            &mut length,
        )
    };
    if result == 0 {
        Ok(credentials.uid)
    } else {
        Err(io::Error::last_os_error())
    }
}

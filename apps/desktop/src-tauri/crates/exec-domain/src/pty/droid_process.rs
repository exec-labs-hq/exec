//! Droid's interactive leader owns exactly one hop to its same-executable exec worker.
use super::process_identity::ProcessIdentity;
use std::path::PathBuf;

const MAX_ARGUMENT_BYTES: usize = 262_144;

pub(super) fn verified_worker(
    candidate_pid: u32,
    leader: ProcessIdentity,
) -> Option<ProcessIdentity> {
    if !leader.is_live() || candidate_pid == leader.pid() {
        return None;
    }
    let candidate = ProcessIdentity::capture(candidate_pid)?;
    let (parent, executable) = identity(candidate_pid)?;
    let (_, leader_executable) = identity(leader.pid())?;
    let args = arguments(candidate_pid)?;
    if !matches_worker(
        parent,
        leader.pid(),
        &executable.canonicalize().ok()?,
        &leader_executable.canonicalize().ok()?,
        &args,
    ) || !leader.is_live()
        || ProcessIdentity::capture(candidate_pid) != Some(candidate)
    {
        return None;
    }
    Some(candidate)
}

fn matches_worker(
    parent: u32,
    leader: u32,
    executable: &std::path::Path,
    leader_executable: &std::path::Path,
    args: &[Vec<u8>],
) -> bool {
    parent == leader
        && executable == leader_executable
        && args.get(1).map(Vec::as_slice) == Some(b"exec")
        && exact_pair(args, b"--input-format")
        && exact_pair(args, b"--output-format")
}
fn exact_pair(args: &[Vec<u8>], flag: &[u8]) -> bool {
    let mut found = false;
    let end = args
        .iter()
        .position(|value| value == b"--")
        .unwrap_or(args.len());
    let args = &args[..end];
    for (index, value) in args.iter().enumerate() {
        if value == flag {
            if found || args.get(index + 1).map(Vec::as_slice) != Some(b"stream-jsonrpc") {
                return false;
            }
            found = true;
        }
        // Another spelling of the same flag would make vendor interpretation ambiguous.
        if value.starts_with(flag) && value.get(flag.len()) == Some(&b'=') {
            return false;
        }
    }
    found
}

#[cfg(target_os = "macos")]
fn identity(pid: u32) -> Option<(u32, PathBuf)> {
    use std::{ffi::OsString, os::unix::ffi::OsStringExt};
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of_val(&info) as i32;
    // SAFETY: the live output struct has precisely the byte size passed to the OS.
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
    let mut path = [0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: the path buffer is live and the supplied capacity matches it.
    if unsafe { libc::proc_pidpath(pid as i32, path.as_mut_ptr().cast(), path.len() as u32) } <= 0 {
        return None;
    }
    let end = path.iter().position(|byte| *byte == 0)?;
    Some((
        info.pbi_ppid,
        OsString::from_vec(path[..end].to_vec()).into(),
    ))
}
#[cfg(target_os = "macos")]
fn arguments(pid: u32) -> Option<Vec<Vec<u8>>> {
    let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid as i32];
    let mut size = 0usize;
    // SAFETY: the MIB and output size are live; null output requests only its bounded size.
    if unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            mib.len() as u32,
            std::ptr::null_mut(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    } != 0
        || !(5..=MAX_ARGUMENT_BYTES).contains(&size)
    {
        return None;
    }
    let mut raw = vec![0u8; size];
    // SAFETY: raw owns exactly size bytes; sysctl cannot write past that capacity.
    if unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            mib.len() as u32,
            raw.as_mut_ptr().cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    } != 0
        || size > raw.len()
    {
        return None;
    }
    raw.truncate(size);
    mac_arguments(&raw)
}
#[cfg(any(target_os = "macos", test))]
fn mac_arguments(raw: &[u8]) -> Option<Vec<Vec<u8>>> {
    if raw.len() > MAX_ARGUMENT_BYTES {
        return None;
    }
    let argc = i32::from_ne_bytes(raw.get(..4)?.try_into().ok()?);
    if !(1..=4096).contains(&argc) {
        return None;
    }
    let tail = raw.get(4..)?;
    let executable_end = tail.iter().position(|byte| *byte == 0)?;
    let tail = tail.get(executable_end + 1..)?;
    let start = tail.iter().position(|byte| *byte != 0)?;
    let mut cursor = &tail[start..];
    let mut args = Vec::with_capacity(argc as usize);
    for _ in 0..argc {
        let end = cursor.iter().position(|byte| *byte == 0)?;
        args.push(cursor[..end].to_vec());
        cursor = &cursor[end + 1..];
    }
    Some(args)
}
#[cfg(any(target_os = "linux", target_os = "android"))]
fn identity(pid: u32) -> Option<(u32, PathBuf)> {
    let status = read_bounded(&format!("/proc/{pid}/status"), 65_536)?;
    let text = std::str::from_utf8(&status).ok()?;
    let parent = text
        .lines()
        .find_map(|line| line.strip_prefix("PPid:"))?
        .trim()
        .parse()
        .ok()?;
    Some((parent, std::fs::read_link(format!("/proc/{pid}/exe")).ok()?))
}
#[cfg(any(target_os = "linux", target_os = "android"))]
fn arguments(pid: u32) -> Option<Vec<Vec<u8>>> {
    let raw = read_bounded(&format!("/proc/{pid}/cmdline"), MAX_ARGUMENT_BYTES)?;
    if raw.last() != Some(&0) {
        return None;
    }
    Some(
        raw[..raw.len() - 1]
            .split(|byte| *byte == 0)
            .map(<[u8]>::to_vec)
            .collect(),
    )
}
#[cfg(any(target_os = "linux", target_os = "android"))]
fn read_bounded(path: &str, limit: usize) -> Option<Vec<u8>> {
    use std::io::Read;
    let mut raw = vec![];
    std::fs::File::open(path)
        .ok()?
        .take(limit as u64 + 1)
        .read_to_end(&mut raw)
        .ok()?;
    (raw.len() <= limit).then_some(raw)
}
#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "android")))]
fn identity(_: u32) -> Option<(u32, PathBuf)> {
    None
}
#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "android")))]
fn arguments(_: u32) -> Option<Vec<Vec<u8>>> {
    None
}

#[cfg(all(
    test,
    any(target_os = "macos", target_os = "linux", target_os = "android")
))]
#[path = "droid_process_tests.rs"]
mod tests;

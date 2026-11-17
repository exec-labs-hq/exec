//! Bounded cleanup for one owned Prime daemon, protocol 7.
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::fd::FromRawFd;
use std::os::unix::{fs::FileTypeExt, net::UnixStream};
use std::path::Path;
use std::time::{Duration, Instant};

#[path = "prime_mcp_processes.rs"]
mod processes;
pub(super) use processes::OwnedProcesses;

pub(super) const MAX_FRAME: usize = 16_384;
pub(super) const CLOSE_ID: &str = "exec-terminal-close";

fn remaining(deadline: Instant) -> Result<Duration, ()> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|time| !time.is_zero())
        .ok_or(())
}

/// A successful acknowledgement starts shutdown; only OS birth-liveness completes it.
pub(super) fn close_private(
    path: &Path,
    owned: &mut OwnedProcesses,
    timeout: Duration,
) -> Result<(), ()> {
    if owned.identified() && owned.stopped()? {
        return Ok(());
    }
    if !owned.identified()
        && matches!(path.symlink_metadata(),Err(error) if error.kind()==std::io::ErrorKind::NotFound)
    {
        return Ok(());
    }
    let start = Instant::now();
    let deadline = start + timeout;
    let normal = start + timeout / 3;
    let _ = request(path, owned, false, normal);
    if !owned.identified() {
        return Err(());
    }
    if wait_stopped(owned, normal)? {
        return Ok(());
    }
    let _ = request(path, owned, true, start + timeout * 2 / 3);
    if wait_stopped(owned, deadline)? {
        Ok(())
    } else {
        Err(())
    }
}
#[cfg(test)]
pub(super) fn shutdown_private(path: &Path, timeout: Duration) -> Result<(), ()> {
    close_private(path, &mut OwnedProcesses::default(), timeout)
}
fn wait_stopped(owned: &mut OwnedProcesses, deadline: Instant) -> Result<bool, ()> {
    loop {
        if owned.stopped()? {
            return Ok(true);
        }
        let Some(left) = deadline.checked_duration_since(Instant::now()) else {
            return Ok(false);
        };
        std::thread::sleep(left.min(Duration::from_millis(20)));
    }
}
fn request(
    path: &Path,
    owned: &mut OwnedProcesses,
    force: bool,
    deadline: Instant,
) -> Result<(), ()> {
    match path.symlink_metadata() {
        Ok(metadata) if metadata.file_type().is_socket() => {}
        _ => return Err(()),
    }
    let stream = connect_private(path, deadline)?;
    let mut reader = BufReader::new(stream);
    let hello = frame(&mut reader, deadline)?;
    if hello["type"] != "daemon_hello"
        || hello["protocol"]["name"] != "prime-agent.daemon"
        || hello["protocol"]["version"] != 7
    {
        return Err(());
    }
    owned.observe(reader.get_ref())?;
    let mut request=serde_json::to_vec(&json!({"type":"command","id":CLOSE_ID,
        "protocol":{"name":"prime-agent.daemon","version":7},"command":{"type":"shutdown","force":force}})).map_err(|_|())?;
    request.push(b'\n');
    reader
        .get_mut()
        .set_write_timeout(Some(remaining(deadline)?))
        .map_err(|_| ())?;
    reader.get_mut().write_all(&request).map_err(|_| ())?;
    loop {
        let reply = frame(&mut reader, deadline)?;
        if reply["id"] != CLOSE_ID {
            continue;
        }
        return if reply["type"] == "response"
            && reply["command"] == "shutdown"
            && reply["success"] == true
        {
            Ok(())
        } else {
            Err(())
        };
    }
}

fn frame(reader: &mut BufReader<UnixStream>, deadline: Instant) -> Result<Value, ()> {
    let mut bytes = Vec::new();
    loop {
        reader
            .get_mut()
            .set_read_timeout(Some(remaining(deadline)?))
            .map_err(|_| ())?;
        let chunk = reader.fill_buf().map_err(|_| ())?;
        if chunk.is_empty() {
            return Err(());
        }
        let count = chunk
            .iter()
            .position(|byte| *byte == b'\n')
            .map_or(chunk.len(), |i| i + 1);
        if bytes.len() + count > MAX_FRAME {
            return Err(());
        }
        let complete = chunk[count - 1] == b'\n';
        bytes.extend_from_slice(&chunk[..count]);
        reader.consume(count);
        if complete {
            return serde_json::from_slice(&bytes).map_err(|_| ());
        }
    }
}

fn connect_private(path: &Path, deadline: Instant) -> Result<UnixStream, ()> {
    let bytes = path.as_os_str().as_encoded_bytes();
    // SAFETY: sockaddr_un is initialized before passing it and its exact length to connect.
    let mut address: libc::sockaddr_un = unsafe { std::mem::zeroed() };
    if bytes.len() >= address.sun_path.len() {
        return Err(());
    }
    address.sun_family = libc::AF_UNIX as libc::sa_family_t;
    #[cfg(target_os = "macos")]
    {
        address.sun_len = std::mem::size_of_val(&address) as u8;
    }
    for (target, source) in address.sun_path.iter_mut().zip(bytes) {
        *target = *source as libc::c_char;
    }
    // SAFETY: a successful socket call returns a unique descriptor owned by stream.
    let fd = unsafe { libc::socket(libc::AF_UNIX, libc::SOCK_STREAM, 0) };
    if fd < 0 {
        return Err(());
    }
    let stream = unsafe { UnixStream::from_raw_fd(fd) };
    // SAFETY: fd is valid for this stream's lifetime.
    if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } < 0 {
        return Err(());
    }
    stream.set_nonblocking(true).map_err(|_| ())?;
    let connected = unsafe {
        libc::connect(
            fd,
            (&address as *const libc::sockaddr_un).cast(),
            std::mem::size_of_val(&address) as libc::socklen_t,
        )
    };
    if connected != 0 {
        if !matches!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::EINPROGRESS) | Some(libc::EAGAIN)
        ) {
            return Err(());
        }
        let mut event = libc::pollfd {
            fd,
            events: libc::POLLOUT,
            revents: 0,
        };
        let millis = remaining(deadline)?.as_millis().min(i32::MAX as u128) as i32;
        // SAFETY: event is live and connect waits at most the remaining deadline.
        if unsafe { libc::poll(&mut event, 1, millis) } <= 0
            || stream.take_error().map_err(|_| ())?.is_some()
        {
            return Err(());
        }
    }
    stream.set_nonblocking(false).map_err(|_| ())?;
    #[cfg(target_os = "macos")]
    {
        let enabled: libc::c_int = 1;
        // SAFETY: option pointer and length refer to the same valid integer.
        if unsafe {
            libc::setsockopt(
                fd,
                libc::SOL_SOCKET,
                libc::SO_NOSIGPIPE,
                (&enabled as *const libc::c_int).cast(),
                std::mem::size_of_val(&enabled) as libc::socklen_t,
            )
        } != 0
        {
            return Err(());
        }
    }
    Ok(stream)
}

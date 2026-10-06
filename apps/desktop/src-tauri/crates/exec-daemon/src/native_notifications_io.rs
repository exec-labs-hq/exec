use std::fs;
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::{Duration, Instant};

use super::{NativeNotificationError, NotificationReadiness};
use NativeNotificationError::Unavailable;

pub(super) fn private_runtime(path: &Path) -> Result<(), NativeNotificationError> {
    if !path.is_absolute() {
        return Err(Unavailable);
    }
    // Validate the nearest existing ancestor before mkdir. Validating only
    // afterwards would already have created a directory through a symlink.
    let mut ancestor = path;
    loop {
        match fs::symlink_metadata(ancestor) {
            Ok(metadata) => {
                if !metadata.is_dir()
                    || metadata.file_type().is_symlink()
                    || ancestor.canonicalize().map_err(|_| Unavailable)? != ancestor
                {
                    return Err(Unavailable);
                }
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                ancestor = ancestor.parent().ok_or(Unavailable)?;
            }
            Err(_) => return Err(Unavailable),
        }
    }
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)
        .map_err(|_| Unavailable)?;
    let metadata = fs::symlink_metadata(path).map_err(|_| Unavailable)?;
    // SAFETY: geteuid is a side-effect-free OS query without preconditions.
    let uid = unsafe { libc::geteuid() };
    if !metadata.is_dir()
        || metadata.uid() != uid
        || metadata.mode() & 0o777 != 0o700
        || path.canonicalize().map_err(|_| Unavailable)? != path
    {
        return Err(Unavailable);
    }
    Ok(())
}

pub(super) fn connect(path: &Path) -> Result<UnixStream, NativeNotificationError> {
    let metadata = fs::symlink_metadata(path).map_err(|_| Unavailable)?;
    // SAFETY: geteuid has no preconditions.
    let uid = unsafe { libc::geteuid() };
    if !metadata.file_type().is_socket()
        || metadata.uid() != uid
        || metadata.mode() & 0o777 != 0o600
    {
        return Err(Unavailable);
    }
    let bytes = path.as_os_str().as_encoded_bytes();
    // SAFETY: zero initializes the sockaddr storage including its path tail.
    let mut address: libc::sockaddr_un = unsafe { std::mem::zeroed() };
    if bytes.len() >= address.sun_path.len() {
        return Err(Unavailable);
    }
    address.sun_family = libc::AF_UNIX as libc::sa_family_t;
    #[cfg(target_os = "macos")]
    {
        address.sun_len = std::mem::size_of_val(&address) as u8;
    }
    for (destination, source) in address.sun_path.iter_mut().zip(bytes) {
        *destination = *source as libc::c_char;
    }
    // SAFETY: socket creates a new owned descriptor with constant valid flags.
    let fd = unsafe { libc::socket(libc::AF_UNIX, libc::SOCK_STREAM, 0) };
    if fd < 0 {
        return Err(Unavailable);
    }
    // SAFETY: fd is uniquely owned after a successful socket call.
    let stream = unsafe { UnixStream::from_raw_fd(fd) };
    // SAFETY: fd is valid and FD_CLOEXEC is the descriptor flag required here.
    if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } < 0 {
        return Err(Unavailable);
    }
    stream.set_nonblocking(true).map_err(|_| Unavailable)?;
    // SAFETY: address and its exact length remain valid for this connect call.
    let connected = unsafe {
        libc::connect(
            fd,
            (&address as *const libc::sockaddr_un).cast(),
            std::mem::size_of_val(&address) as libc::socklen_t,
        )
    };
    if connected != 0 {
        let error = std::io::Error::last_os_error();
        if !matches!(
            error.raw_os_error(),
            Some(libc::EINPROGRESS) | Some(libc::EAGAIN)
        ) {
            return Err(Unavailable);
        }
        let mut event = libc::pollfd {
            fd,
            events: libc::POLLOUT,
            revents: 0,
        };
        // SAFETY: event is a live pollfd; connect waits at most 100 ms.
        if unsafe { libc::poll(&mut event, 1, 100) } <= 0
            || stream.take_error().map_err(|_| Unavailable)?.is_some()
        {
            return Err(Unavailable);
        }
    }
    stream.set_nonblocking(false).map_err(|_| Unavailable)?;
    #[cfg(target_os = "macos")]
    {
        let enabled: libc::c_int = 1;
        // SAFETY: option storage and its length agree, and stream owns the fd.
        if unsafe {
            libc::setsockopt(
                stream.as_raw_fd(),
                libc::SOL_SOCKET,
                libc::SO_NOSIGPIPE,
                (&enabled as *const libc::c_int).cast(),
                std::mem::size_of_val(&enabled) as libc::socklen_t,
            )
        } != 0
        {
            return Err(Unavailable);
        }
    }
    Ok(stream)
}

fn exchange(stream: &mut UnixStream, payload: &[u8]) -> Result<Vec<u8>, NativeNotificationError> {
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut frame = payload.to_vec();
    frame.push(b'\n');
    let mut remaining = frame.as_slice();
    while !remaining.is_empty() {
        stream
            .set_write_timeout(Some(time_left(deadline)?))
            .map_err(|_| Unavailable)?;
        let written = stream.write(remaining).map_err(|_| Unavailable)?;
        if written == 0 {
            return Err(Unavailable);
        }
        remaining = &remaining[written..];
    }
    let mut reply = Vec::new();
    let mut buffer = [0u8; 64];
    loop {
        stream
            .set_read_timeout(Some(time_left(deadline)?))
            .map_err(|_| Unavailable)?;
        let count = stream.read(&mut buffer).map_err(|_| Unavailable)?;
        if count == 0 {
            return Err(Unavailable);
        }
        reply.extend_from_slice(&buffer[..count]);
        if reply.len() > 256 {
            return Err(Unavailable);
        }
        if reply.contains(&b'\n') {
            return Ok(reply);
        }
    }
}

fn time_left(deadline: Instant) -> Result<Duration, NativeNotificationError> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|time| !time.is_zero())
        .ok_or(Unavailable)
}

pub(super) fn submit(
    stream: &mut UnixStream,
    payload: &[u8],
) -> Result<(), NativeNotificationError> {
    if exchange(stream, payload)? == b"{\"status\":\"submitted\"}\n" {
        Ok(())
    } else {
        Err(Unavailable)
    }
}

pub(super) fn readiness(
    stream: &mut UnixStream,
) -> Result<NotificationReadiness, NativeNotificationError> {
    let reply = exchange(stream, b"{\"version\":1,\"request\":\"readiness\"}")?;
    match reply.as_slice() {
        b"{\"status\":\"ready\"}\n" => Ok(NotificationReadiness::Ready),
        b"{\"status\":\"pending\"}\n" => Ok(NotificationReadiness::Pending),
        b"{\"status\":\"denied\"}\n" => Ok(NotificationReadiness::Denied),
        _ => Err(Unavailable),
    }
}

//! A pipe lifetime survives PID reuse and never blocks a runtime thread.
use crate::shutdown::ShutdownCoordinator;
use std::{
    io,
    os::fd::{AsRawFd, FromRawFd, OwnedFd},
};
use tokio::io::unix::AsyncFd;

pub async fn watch(shutdown: ShutdownCoordinator) -> io::Result<()> {
    let fd = unsafe { libc::dup(libc::STDIN_FILENO) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let fd = unsafe { OwnedFd::from_raw_fd(fd) };
    let flags = unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_GETFL) };
    if flags < 0
        || unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0
    {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `fd` is an owned, open descriptor, and `AsyncFd` takes ownership, so it stays open and unchanged for the
    // `AsyncFd`'s whole life, which is what `register` requires. (`AsyncFd::new` is deprecated as unsound for raw fds.)
    let pipe = unsafe { AsyncFd::register(fd) }?;
    loop {
        let mut ready = pipe.readable().await?;
        match ready.try_io(|inner| {
            let mut byte = 0u8;
            let count = unsafe {
                libc::read(
                    inner.get_ref().as_raw_fd(),
                    (&mut byte as *mut u8).cast(),
                    1,
                )
            };
            if count < 0 {
                Err(io::Error::last_os_error())
            } else {
                Ok(count)
            }
        }) {
            Ok(Ok(0)) => {
                shutdown.shutdown();
                return Ok(());
            }
            Ok(Err(error)) if error.kind() != io::ErrorKind::Interrupted => return Err(error),
            _ => {}
        }
    }
}

//! One deadline covers writer admission and every partial local socket send.
use std::io;
use std::net::Shutdown;
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, TryLockError};
use std::time::{Duration, Instant};

const WRITE_BUDGET: Duration = Duration::from_secs(3);
const RETRY_DELAY: Duration = Duration::from_millis(5);
const SEND_WAIT: Duration = Duration::from_millis(50);

pub(crate) struct LocalWriter {
    pub(super) stream: Mutex<UnixStream>,
    interrupt: UnixStream,
    closed: AtomicBool,
}

impl LocalWriter {
    pub(super) fn new(stream: UnixStream) -> io::Result<Self> {
        let interrupt = stream.try_clone()?;
        Ok(Self {
            stream: Mutex::new(stream),
            interrupt,
            closed: AtomicBool::new(false),
        })
    }

    pub(super) fn write<T: serde::Serialize>(
        &self,
        value: &T,
    ) -> Result<(), super::DaemonClientError> {
        let deadline = Instant::now() + WRITE_BUDGET;
        let mut bytes = serde_json::to_vec(value).map_err(|error| {
            super::connect::io_error(io::Error::new(io::ErrorKind::InvalidData, error))
        })?;
        if bytes.len() >= crate::transport::frame::MAX_FRAME_BYTES {
            return Err(super::DaemonClientError::transport(
                "frame exceeds the maximum allowed size",
            ));
        }
        bytes.push(b'\n');
        let result = self.write_bytes(&bytes, deadline);
        if result.is_err() {
            // A timed-out or partial frame makes the connection unusable. Closing
            // never waits for this mutex and never retries buffered frame bytes.
            self.close();
        }
        result.map_err(super::connect::io_error)
    }

    fn write_bytes(&self, bytes: &[u8], deadline: Instant) -> io::Result<()> {
        let stream = loop {
            self.ensure_open()?;
            remaining(deadline)?;
            match self.stream.try_lock() {
                Ok(stream) => break stream,
                Err(TryLockError::WouldBlock) => pause(deadline)?,
                Err(TryLockError::Poisoned(_)) => {
                    return Err(io::Error::other("the local channel writer is unavailable"))
                }
            }
        };
        let result = self.send_bytes(&stream, bytes, deadline);
        if result.is_err() {
            // Keep admission closed before releasing this guard: a failed
            // partial frame must never be followed by another frame.
            self.close();
        }
        result
    }

    fn send_bytes(
        &self,
        stream: &UnixStream,
        mut bytes: &[u8],
        deadline: Instant,
    ) -> io::Result<()> {
        while !bytes.is_empty() {
            self.ensure_open()?;
            // Darwin AF_UNIX can still wait inside send despite MSG_DONTWAIT.
            // Bound each kernel wait too; progress never renews our deadline.
            stream.set_write_timeout(Some(SEND_WAIT.min(remaining(deadline)?)))?;
            // SAFETY: the live mutex guard owns this descriptor; bytes remains
            // readable for its full length until this send returns. LocalReader
            // preserves blocking read semantics on the shared nonblocking socket.
            let count = unsafe {
                libc::send(
                    stream.as_raw_fd(),
                    bytes.as_ptr().cast(),
                    bytes.len(),
                    libc::MSG_DONTWAIT | libc::MSG_NOSIGNAL,
                )
            };
            if count > 0 {
                bytes = &bytes[count as usize..];
            } else if count == 0 {
                return Err(io::Error::new(
                    io::ErrorKind::WriteZero,
                    "the local channel closed while writing",
                ));
            } else {
                let error = io::Error::last_os_error();
                match error.kind() {
                    io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut => pause(deadline)?,
                    io::ErrorKind::Interrupted => {}
                    _ => return Err(error),
                }
            }
        }
        Ok(())
    }

    pub(super) fn close(&self) {
        self.closed.store(true, Ordering::Release);
        let _ = self.interrupt.shutdown(Shutdown::Both);
    }

    fn ensure_open(&self) -> io::Result<()> {
        if self.closed.load(Ordering::Acquire) {
            Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "the local channel is closed",
            ))
        } else {
            Ok(())
        }
    }
}

fn remaining(deadline: Instant) -> io::Result<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|value| !value.is_zero())
        .ok_or_else(|| io::Error::new(io::ErrorKind::TimedOut, "the local channel write timed out"))
}

fn pause(deadline: Instant) -> io::Result<()> {
    std::thread::sleep(RETRY_DELAY.min(remaining(deadline)?));
    Ok(())
}

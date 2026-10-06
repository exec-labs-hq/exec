//! Preserve a frame's buffered bytes while a nonblocking local socket waits.
use std::io::{self, Read};
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;

pub(crate) struct LocalReader {
    stream: UnixStream,
    nonblocking: bool,
}

impl LocalReader {
    pub(super) fn new(stream: UnixStream) -> Self {
        Self {
            stream,
            nonblocking: false,
        }
    }

    pub(super) fn begin_session(&mut self) -> io::Result<()> {
        // Duplicated UnixStream descriptors share this flag with the writer.
        // Switch only after blocking authorization/hello reads have completed.
        self.stream.set_nonblocking(true)?;
        self.nonblocking = true;
        Ok(())
    }

    fn wait_until_readable(&self) -> io::Result<()> {
        let mut descriptor = libc::pollfd {
            fd: self.stream.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        loop {
            // SAFETY: this live reader owns the descriptor and passes one
            // initialized pollfd. Socket shutdown wakes this idle reader too.
            let result = unsafe { libc::poll(&mut descriptor, 1, -1) };
            if result > 0 {
                return Ok(());
            }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted {
                return Err(error);
            }
        }
    }
}

impl Read for LocalReader {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        loop {
            match self.stream.read(bytes) {
                Err(error) if self.nonblocking && error.kind() == io::ErrorKind::WouldBlock => {
                    // Retry inside Read so read_frame keeps its partial line.
                    self.wait_until_readable()?;
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                result => return result,
            }
        }
    }
}

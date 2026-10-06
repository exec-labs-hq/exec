//! Bounded, nonblocking output drainage shared by native command runners.
use std::io::{self, Read};

#[cfg(unix)]
use std::os::fd::AsRawFd;
#[cfg(windows)]
use std::os::windows::io::AsRawHandle;

#[cfg(unix)]
pub trait PipeSource: Read + AsRawFd {}
#[cfg(unix)]
impl<T: Read + AsRawFd> PipeSource for T {}
#[cfg(windows)]
pub trait PipeSource: Read + AsRawHandle {}
#[cfg(windows)]
impl<T: Read + AsRawHandle> PipeSource for T {}
#[cfg(not(any(unix, windows)))]
pub trait PipeSource: Read {}
#[cfg(not(any(unix, windows)))]
impl<T: Read> PipeSource for T {}

/// Keeps one stream's cap while giving continuous writers finite work per poll.
pub struct CappedPipe<P: PipeSource> {
    stream: P,
    kept: Vec<u8>,
    limit: usize,
    truncated: bool,
    finished: bool,
}

impl<P: PipeSource> CappedPipe<P> {
    pub fn new(stream: P, limit: usize) -> io::Result<Self> {
        #[cfg(unix)]
        {
            let fd = stream.as_raw_fd();
            let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
            if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0
            {
                return Err(io::Error::last_os_error());
            }
        }
        #[cfg(not(any(unix, windows)))]
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "nonblocking pipes unavailable",
        ));
        #[cfg(any(unix, windows))]
        Ok(Self {
            stream,
            kept: Vec::new(),
            limit,
            truncated: false,
            finished: false,
        })
    }

    /// At most 64KiB is read per call, then the runner rechecks time/cancellation.
    pub fn drain(&mut self) -> io::Result<()> {
        if self.finished {
            return Ok(());
        }
        let mut buffer = [0_u8; 4096];
        for _ in 0..16 {
            #[cfg(windows)]
            let bytes = match self.available_bytes()? {
                None => {
                    self.finished = true;
                    return Ok(());
                }
                Some(0) => return Ok(()),
                Some(bytes) => bytes.min(buffer.len()),
            };
            #[cfg(not(windows))]
            let bytes = buffer.len();
            match self.stream.read(&mut buffer[..bytes]) {
                Ok(0) => {
                    self.finished = true;
                    return Ok(());
                }
                Ok(read) => {
                    let take = self.limit.saturating_sub(self.kept.len()).min(read);
                    self.kept.extend_from_slice(&buffer[..take]);
                    self.truncated |= take < read;
                }
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => return Ok(()),
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    pub fn is_finished(&self) -> bool {
        self.finished
    }

    pub fn into_output(self) -> (Vec<u8>, bool) {
        (self.kept, self.truncated)
    }

    #[cfg(windows)]
    fn available_bytes(&self) -> io::Result<Option<usize>> {
        use std::ffi::c_void;
        #[link(name = "kernel32")]
        extern "system" {
            fn PeekNamedPipe(
                handle: *mut c_void,
                buffer: *mut c_void,
                size: u32,
                read: *mut u32,
                available: *mut u32,
                left: *mut u32,
            ) -> i32;
        }
        let mut available = 0;
        let success = unsafe {
            PeekNamedPipe(
                self.stream.as_raw_handle(),
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
                &mut available,
                std::ptr::null_mut(),
            )
        };
        if success != 0 {
            return Ok(Some(available as usize));
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(109) {
            Ok(None)
        } else {
            Err(error)
        }
    }
}

//! Generic `(Read, Write)` transport adapter for `DaemonClient` (e.g. `execd ssh-stdio`).
//!
//! Preserves exact Lane A + Lane B framing and handshake semantics over any pair
//! of byte streams (such as SSH `ChildStdout` + `ChildStdin`) and ensures both
//! remote EOF and local close wake every in-flight unary/stream waiter immediately.

use std::io::{self, BufReader, BufWriter, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Once};

use crate::client::connect::{connect_authenticated, io_error, ConnectionOptions};
use crate::client::{DaemonClient, DaemonClientError, SharedReader, SharedWriter};
use crate::wire::ClientTransportFrame;

pub(crate) struct StdioWriter {
    stream: Mutex<Option<BufWriter<Box<dyn Write + Send>>>>,
    closed: AtomicBool,
    teardown: Once,
    on_close: Option<Arc<dyn Fn() + Send + Sync>>,
}

impl StdioWriter {
    fn new<W: Write + Send + 'static>(
        writer: W,
        on_close: Option<Arc<dyn Fn() + Send + Sync>>,
    ) -> Self {
        Self {
            stream: Mutex::new(Some(BufWriter::new(Box::new(writer)))),
            closed: AtomicBool::new(false),
            teardown: Once::new(),
            on_close,
        }
    }

    pub(crate) fn write<T: serde::Serialize>(&self, value: &T) -> Result<(), DaemonClientError> {
        if self.closed.load(Ordering::Acquire) {
            return Err(DaemonClientError::transport("the stdio channel is closed"));
        }
        let mut guard = self
            .stream
            .lock()
            .map_err(|_| DaemonClientError::transport("the stdio channel writer is unavailable"))?;
        if self.closed.load(Ordering::Acquire) {
            return Err(DaemonClientError::transport("the stdio channel is closed"));
        }
        let Some(writer) = guard.as_mut() else {
            return Err(DaemonClientError::transport("the stdio channel is closed"));
        };
        if let Err(error) = crate::transport::frame::write_frame(writer, value) {
            drop(guard);
            self.close();
            return Err(io_error(error));
        }
        Ok(())
    }

    pub(crate) fn close(&self) {
        self.closed.store(true, Ordering::Release);
        self.teardown.call_once(|| {
            if let Ok(mut guard) = self.stream.try_lock() {
                // Discard partial frames without flushing the closed stream.
                let _ = guard.take().map(BufWriter::into_parts);
            }
            if let Some(callback) = &self.on_close {
                let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| callback()));
            }
        });
    }
}

pub(crate) struct StdioReader {
    reader: BufReader<Box<dyn Read + Send>>,
    writer: Arc<StdioWriter>,
}

impl StdioReader {
    fn new<R: Read + Send + 'static>(reader: R, writer: Arc<StdioWriter>) -> Self {
        Self {
            reader: BufReader::new(Box::new(reader)),
            writer,
        }
    }

    pub(crate) fn read(&mut self) -> io::Result<Option<serde_json::Value>> {
        let frame = crate::transport::frame::read_frame(&mut self.reader);
        match &frame {
            Ok(Some(_)) => {}
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                ) => {}
            // The reader clears pending calls as soon as it observes EOF or a terminal error.
            _ => self.writer.close(),
        }
        frame
    }
}

impl Drop for StdioReader {
    fn drop(&mut self) {
        self.writer.close();
    }
}

/// Opens an authenticated `DaemonClient` over arbitrary byte streams (such as SSH stdio).
pub fn connect_streams<R, W>(
    reader: R,
    writer: W,
    token: &str,
    options: ConnectionOptions,
) -> Result<DaemonClient, DaemonClientError>
where
    R: Read + Send + 'static,
    W: Write + Send + 'static,
{
    connect_streams_internal(reader, writer, token, options, None)
}

/// Opens an authenticated `DaemonClient` over byte streams with a deterministic close hook
/// (for example terminating and reaping the owning SSH child process on teardown).
pub fn connect_streams_with_teardown<R, W, F>(
    reader: R,
    writer: W,
    token: &str,
    options: ConnectionOptions,
    on_close: F,
) -> Result<DaemonClient, DaemonClientError>
where
    R: Read + Send + 'static,
    W: Write + Send + 'static,
    F: Fn() + Send + Sync + 'static,
{
    connect_streams_internal(reader, writer, token, options, Some(Arc::new(on_close)))
}

fn connect_streams_internal<R, W>(
    reader: R,
    writer: W,
    token: &str,
    options: ConnectionOptions,
    on_close: Option<Arc<dyn Fn() + Send + Sync>>,
) -> Result<DaemonClient, DaemonClientError>
where
    R: Read + Send + 'static,
    W: Write + Send + 'static,
{
    let auth = ClientTransportFrame::Auth {
        token: token.to_owned(),
        principal: options.principal.clone(),
        session_epoch: options.session_epoch,
    };
    let shared_writer = Arc::new(StdioWriter::new(writer, on_close));
    let shared_reader = StdioReader::new(reader, shared_writer.clone());
    connect_authenticated(
        SharedReader::Stdio(shared_reader),
        SharedWriter::Stdio(shared_writer),
        auth,
        options,
        true,
    )
}

impl DaemonClient {
    /// Connects over any `(Read, Write)` byte-stream pair (such as `execd ssh-stdio`).
    pub fn connect_streams<R, W>(
        reader: R,
        writer: W,
        token: &str,
        options: ConnectionOptions,
    ) -> Result<Self, DaemonClientError>
    where
        R: Read + Send + 'static,
        W: Write + Send + 'static,
    {
        connect_streams(reader, writer, token, options)
    }

    /// Connects over any `(Read, Write)` byte-stream pair with a teardown callback.
    pub fn connect_streams_with_teardown<R, W, F>(
        reader: R,
        writer: W,
        token: &str,
        options: ConnectionOptions,
        on_close: F,
    ) -> Result<Self, DaemonClientError>
    where
        R: Read + Send + 'static,
        W: Write + Send + 'static,
        F: Fn() + Send + Sync + 'static,
    {
        connect_streams_with_teardown(reader, writer, token, options, on_close)
    }
}

#[cfg(test)]
#[path = "stdio_tests.rs"]
mod tests;

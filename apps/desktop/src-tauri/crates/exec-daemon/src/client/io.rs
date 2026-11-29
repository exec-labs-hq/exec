//! IO dispatch preserves reader framing and the feature-gated TLS harness.
use super::*;
#[cfg(feature = "remote-test-harness")]
use std::io::Write;
#[cfg(feature = "remote-test-harness")]
use std::net::Shutdown;

impl SharedWriter {
    pub(crate) fn write<T: serde::Serialize>(&self, value: &T) -> Result<(), DaemonClientError> {
        match self {
            Self::Local(writer) => writer.write(value),
            Self::Stdio(writer) => writer.write(value),
            #[cfg(feature = "remote-test-harness")]
            Self::Remote(stream) => {
                let mut stream = stream.lock().map_err(|_| {
                    DaemonClientError::transport("the remote test channel writer is unavailable")
                })?;
                crate::transport::frame::write_frame(stream.get_mut(), value)
                    .map_err(connect::io_error)
            }
        }
    }

    pub(super) fn close(&self) {
        match self {
            Self::Local(writer) => writer.close(),
            Self::Stdio(writer) => writer.close(),
            #[cfg(feature = "remote-test-harness")]
            Self::Remote(stream) => {
                if let Ok(mut stream) = stream.lock() {
                    let _ = stream.get_mut().flush();
                    let _ = stream.get_ref().get_ref().shutdown(Shutdown::Both);
                }
            }
        }
    }
}

impl SharedReader {
    pub(super) fn begin_session(&mut self) -> std::io::Result<()> {
        match self {
            Self::Local(reader) => reader.get_mut().begin_session(),
            Self::Stdio(_) => Ok(()),
            #[cfg(feature = "remote-test-harness")]
            Self::Remote(_) => Ok(()),
        }
    }

    pub(crate) fn read(&mut self) -> std::io::Result<Option<serde_json::Value>> {
        match self {
            Self::Local(reader) => crate::transport::frame::read_frame(reader),
            Self::Stdio(reader) => reader.read(),
            #[cfg(feature = "remote-test-harness")]
            Self::Remote(stream) => {
                let mut stream = stream.lock().map_err(|_| {
                    std::io::Error::other("the remote test channel reader is unavailable")
                })?;
                crate::transport::frame::read_frame(&mut *stream)
            }
        }
    }

    #[cfg(feature = "remote-test-harness")]
    pub(crate) fn set_read_timeout(&mut self, timeout: Option<std::time::Duration>) {
        if let Self::Remote(stream) = self {
            if let Ok(stream) = stream.lock() {
                let _ = stream.get_ref().get_ref().set_read_timeout(timeout);
            }
        }
    }
}

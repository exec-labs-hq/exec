//! The agent-facing stdout, shared by the relay loop and the reply reader.

use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use exec_mcp_protocol::framing::write_line;
use serde_json::Value;

/// Whole lines only: one writer at a time, flushed per line. Once a write
/// fails the agent is gone, and the relay stops.
#[derive(Clone)]
pub(crate) struct Output {
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    failed: Arc<AtomicBool>,
}

impl Output {
    pub(crate) fn new(writer: impl Write + Send + 'static) -> Self {
        Self {
            writer: Arc::new(Mutex::new(Box::new(writer))),
            failed: Arc::new(AtomicBool::new(false)),
        }
    }

    pub(crate) fn write_value(&self, message: &Value) {
        let mut writer = self
            .writer
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if write_line(&mut *writer, message).is_err() {
            self.failed.store(true, Ordering::Release);
        }
    }

    /// Relay a line exactly as the hub sent it.
    pub(crate) fn write_raw(&self, line: &[u8]) {
        let mut writer = self
            .writer
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let written = writer
            .write_all(line)
            .and_then(|()| writer.write_all(b"\n"))
            .and_then(|()| writer.flush());
        if written.is_err() {
            self.failed.store(true, Ordering::Release);
        }
    }

    pub(crate) fn has_failed(&self) -> bool {
        self.failed.load(Ordering::Acquire)
    }
}

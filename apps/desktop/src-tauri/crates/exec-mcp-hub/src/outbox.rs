//! One session's outbound messages, written by one dedicated thread.
//!
//! Callers (tool workers, the registry announcing a change) only enqueue, and
//! never wait on the peer. A peer that stops reading fills a small queue and
//! is disconnected instead of stalling anyone else.

use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::Arc;
use std::thread;

use exec_mcp_protocol::framing::write_line;
use serde_json::Value;

/// Messages one session may have queued before it is judged stalled. Replies
/// are bounded by in-flight calls, so a healthy peer never comes close.
const QUEUE_DEPTH: usize = 32;

pub(crate) type Closer = Box<dyn Fn() + Send + Sync>;

pub(crate) struct Outbox {
    queue: SyncSender<Value>,
    closed: AtomicBool,
    /// Set once `initialize` is answered: only then may notifications flow.
    ready: AtomicBool,
    close: Closer,
}

impl Outbox {
    /// Start the writer thread. `close` must end the session's reads too
    /// (for a socket: shut it down), so a dead writer ends the whole session.
    pub(crate) fn start<W: Write + Send + 'static>(
        mut writer: W,
        close: Closer,
    ) -> std::io::Result<Arc<Self>> {
        let (queue, pending) = mpsc::sync_channel::<Value>(QUEUE_DEPTH);
        let outbox = Arc::new(Self {
            queue,
            closed: AtomicBool::new(false),
            ready: AtomicBool::new(false),
            close,
        });
        let owner = Arc::downgrade(&outbox);
        thread::Builder::new()
            .name("mcp-session-writer".to_owned())
            .spawn(move || {
                for message in pending {
                    if write_line(&mut writer, &message).is_err() {
                        if let Some(outbox) = owner.upgrade() {
                            outbox.close();
                        }
                        return;
                    }
                }
            })?;
        Ok(outbox)
    }

    /// Queue a message. `false` when the session is gone or was stalled.
    pub(crate) fn send(&self, message: Value) -> bool {
        if self.closed.load(Ordering::Acquire) {
            return false;
        }
        if self.queue.try_send(message).is_ok() {
            return true;
        }
        self.close();
        false
    }

    /// Queue a notification, but only to a session that has been initialized.
    pub(crate) fn notify(&self, message: Value) {
        if self.ready.load(Ordering::Acquire) {
            self.send(message);
        }
    }

    pub(crate) fn mark_ready(&self) {
        self.ready.store(true, Ordering::Release);
    }

    pub(crate) fn close(&self) {
        if !self.closed.swap(true, Ordering::AcqRel) {
            (self.close)();
        }
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }
}

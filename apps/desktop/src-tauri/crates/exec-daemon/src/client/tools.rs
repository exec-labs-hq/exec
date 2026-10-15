//! The native shell's side of agent tools: publish the catalog, run calls.
//!
//! ```text
//!   connect ─▶ ToolCatalog ─▶ execd
//!   execd ─▶ ToolCall ─▶ reader ─▶ worker thread (at most MAX_RUNNING) ─▶ ToolResult ─▶ execd
//!   execd ─▶ ToolSessionEnded ─▶ reader ─▶ provider.session_ended (returns at once)
//! ```

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use exec_mcp_protocol::tool::{ErrorCode, ToolError, ToolOutcome};

use crate::client::connect::write_locked;
use crate::client::{DaemonClientError, SharedWriter, ToolProvider};
use crate::wire::{ClientTransportFrame, ServerTransportFrame};

/// Calls the shell runs at once: several agents, each working several browser
/// tabs in parallel. More are answered `busy` at once, so a burst of agent
/// calls can never exhaust the app's threads.
const MAX_RUNNING: usize = 8;

type ToolWorker = Box<dyn FnOnce() + Send + 'static>;

#[derive(Clone)]
pub(crate) struct ToolRunner {
    provider: Arc<dyn ToolProvider>,
    writer: SharedWriter,
    running: Arc<AtomicUsize>,
}

impl ToolRunner {
    /// Tell execd which tools this shell offers, and start serving them.
    pub(crate) fn publish(
        provider: Arc<dyn ToolProvider>,
        writer: SharedWriter,
    ) -> Result<Self, DaemonClientError> {
        write_locked(
            &writer,
            &ClientTransportFrame::ToolCatalog {
                tools: provider.catalog(),
                instructions: provider.instructions(),
            },
        )?;
        Ok(Self {
            provider,
            writer,
            running: Arc::new(AtomicUsize::new(0)),
        })
    }

    /// Run one `ToolCall` off the reader thread and reply with its outcome.
    pub(crate) fn handle(&self, frame: serde_json::Value) {
        self.handle_with_spawn(frame, spawn_tool_worker);
    }

    fn handle_with_spawn<F>(&self, frame: serde_json::Value, spawn: F)
    where
        F: FnOnce(ToolWorker) -> std::io::Result<()>,
    {
        let Ok(ServerTransportFrame::ToolCall {
            call_id,
            session,
            tool,
            arguments,
            timeout_ms,
            context,
        }) = serde_json::from_value(frame)
        else {
            return;
        };
        if context
            .as_ref()
            .is_some_and(|context| !context.valid_for(&call_id))
        {
            return self.reply(
                call_id,
                Err(ToolError::new(
                    ErrorCode::NotAllowed,
                    "This session's access is not valid.",
                )),
            );
        }
        let admitted = self
            .running
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |running| {
                (running < MAX_RUNNING).then_some(running + 1)
            })
            .is_ok();
        if !admitted {
            let busy = ToolError::new(ErrorCode::Busy, "The Exec app is busy. Try again shortly.");
            return self.reply(call_id, Err(busy));
        }
        let runner = self.clone();
        let reply_call_id = call_id.clone();
        let worker = Box::new(move || {
            let timeout = Duration::from_millis(timeout_ms);
            let outcome = catch_unwind(AssertUnwindSafe(|| {
                runner.provider.call_with_context(
                    &session,
                    context.as_deref(),
                    &tool,
                    arguments,
                    timeout,
                )
            }))
            .unwrap_or_else(|_| {
                Err(ToolError::new(
                    ErrorCode::Internal,
                    "The tool failed unexpectedly.",
                ))
            });
            runner.running.fetch_sub(1, Ordering::AcqRel);
            runner.reply(call_id, outcome);
        });
        if spawn(worker).is_err() {
            self.running.fetch_sub(1, Ordering::AcqRel);
            self.reply(
                reply_call_id,
                Err(ToolError::new(
                    ErrorCode::Internal,
                    "The Exec app could not start the tool. Try again shortly.",
                )),
            );
        }
    }

    /// Let the provider release what it kept for an ended agent session.
    pub(crate) fn session_ended(&self, frame: serde_json::Value) {
        if let Ok(ServerTransportFrame::ToolSessionEnded { session }) =
            serde_json::from_value(frame)
        {
            let _ = catch_unwind(AssertUnwindSafe(|| {
                self.provider.session_ended(&session);
            }));
        }
    }

    fn reply(&self, call_id: String, outcome: ToolOutcome) {
        let _ = write_locked(
            &self.writer,
            &ClientTransportFrame::ToolResult {
                call_id,
                outcome: outcome.into(),
            },
        );
    }
}

fn spawn_tool_worker(worker: ToolWorker) -> std::io::Result<()> {
    thread::Builder::new()
        .name("exec-tool-call".to_owned())
        .spawn(worker)
        .map(|_| ())
}

#[cfg(test)]
mod tests {
    use std::io::{BufReader, Error, ErrorKind};
    use std::os::unix::net::UnixStream;
    use std::sync::Arc;
    use std::time::Duration;

    use exec_mcp_protocol::tool::{ErrorCode, ToolDescriptor, ToolOutcome};
    use serde_json::json;

    use super::ToolRunner;
    use crate::client::{SharedWriter, ToolProvider};
    use crate::transport::frame::read_frame;
    use crate::wire::ClientTransportFrame;

    struct NeverCalledProvider;

    impl ToolProvider for NeverCalledProvider {
        fn catalog(&self) -> Vec<ToolDescriptor> {
            Vec::new()
        }

        fn instructions(&self) -> Option<String> {
            None
        }

        fn call(
            &self,
            _session: &str,
            _tool: &str,
            _arguments: serde_json::Value,
            _timeout: Duration,
        ) -> ToolOutcome {
            panic!("the injected spawn failure must prevent tool execution")
        }
    }

    #[test]
    fn worker_spawn_failure_returns_one_terminal_tool_error() {
        let (writer_stream, reader_stream) = UnixStream::pair().expect("socket pair");
        reader_stream
            .set_read_timeout(Some(Duration::from_millis(100)))
            .expect("reader timeout");
        let runner = ToolRunner {
            provider: Arc::new(NeverCalledProvider),
            writer: SharedWriter::Local(Arc::new(
                crate::client::local_writer::LocalWriter::new(writer_stream).unwrap(),
            )),
            running: Arc::default(),
        };

        runner.handle_with_spawn(
            json!({
                "t": "tool_call",
                "call_id": "call-1",
                "session": "session-1",
                "tool": "browser_read",
                "arguments": {},
                "timeout_ms": 1_000,
            }),
            |_| Err(Error::other("injected worker spawn failure")),
        );

        let mut reader = BufReader::new(reader_stream);
        let frame = read_frame(&mut reader)
            .expect("spawn failure must produce a terminal frame")
            .expect("spawn failure must not close the connection");
        let ClientTransportFrame::ToolResult { call_id, outcome } =
            serde_json::from_value(frame).expect("tool result frame")
        else {
            panic!("spawn failure must return a tool result");
        };
        assert_eq!(call_id, "call-1");
        let error =
            ToolOutcome::from(outcome).expect_err("spawn failure must return an error outcome");
        assert_eq!(error.code, ErrorCode::Internal);
        assert_eq!(runner.running.load(std::sync::atomic::Ordering::Acquire), 0);
        let error = read_frame(&mut reader).expect_err("spawn failure must return only one result");
        assert!(matches!(
            error.kind(),
            ErrorKind::TimedOut | ErrorKind::WouldBlock
        ));
    }
}

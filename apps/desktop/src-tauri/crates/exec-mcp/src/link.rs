//! One connection to the hub, and the thread that reads its replies.

use std::collections::HashMap;
use std::io::{self, BufReader, Write};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Instant;

use exec_mcp_protocol::framing::{write_line, Line, LineReader};
use exec_mcp_protocol::jsonrpc::{self, Incoming};
use exec_mcp_protocol::limits::{HELLO_TIMEOUT, WRITE_TIMEOUT};
use exec_mcp_protocol::tool::ToolError;
use serde_json::Value;

use crate::handshake::handshake;
use crate::mode::RelayMode;
use crate::offline;
use crate::output::Output;
use crate::socket_deadline::{self, Reader, Writer};

#[cfg(test)]
mod link_tests;

pub(crate) use exec_mcp_protocol::external::RELAY_REQUEST_ID_PREFIX as OWN_ID_PREFIX;

/// Why no link could be opened.
pub(crate) enum Refusal {
    /// Exec is not running (no socket, or it did not answer).
    Unreachable,
    /// The hub answered and declined, with a reason for the agent.
    Rejected(ToolError),
}

pub(crate) struct Link {
    stream: UnixStream,
    state: Arc<Mutex<State>>,
}

/// `alive` and `pending` change together under one lock, so a request is
/// either registered before the reader drains (and gets abandoned by it) or
/// refused (and answered offline by the caller). Never neither.
struct State {
    alive: bool,
    /// id key -> (id, whether it is a tool call)
    pending: HashMap<String, (Value, bool)>,
    /// id key -> where the reply to one of the stub's own requests goes
    probes: HashMap<String, mpsc::Sender<Value>>,
}

impl Link {
    pub(crate) fn open(
        path: &Path,
        output: &Output,
        mode: &RelayMode,
        deadline: Instant,
    ) -> Result<Self, Refusal> {
        mode.validate().map_err(|message| {
            Refusal::Rejected(ToolError::new(
                exec_mcp_protocol::tool::ErrorCode::NotAllowed,
                message,
            ))
        })?;
        // OS credential access has its own deadline. Finish it before opening
        // the socket so it cannot consume the hub's short Hello deadline.
        if let RelayMode::External(external) = mode {
            external
                .credential_until(deadline)
                .map_err(|failure| Refusal::Rejected(failure.tool_error()))?;
        }
        let deadline = deadline.min(Instant::now() + HELLO_TIMEOUT);
        let stream = socket_deadline::connect(path, deadline).map_err(|_| Refusal::Unreachable)?;
        let mut input = BufReader::new(Reader {
            stream: stream.try_clone().map_err(|_| Refusal::Unreachable)?,
            deadline: Some(deadline),
        });
        let mut lines = LineReader::default();
        handshake(&stream, &mut input, &mut lines, mode, deadline)?;
        input.get_mut().deadline = None;
        stream
            .set_read_timeout(None)
            .map_err(|_| Refusal::Unreachable)?;

        let state = Arc::new(Mutex::new(State {
            alive: true,
            pending: HashMap::new(),
            probes: HashMap::new(),
        }));
        let reader_state = state.clone();
        let reader_output = output.clone();
        thread::Builder::new()
            .name("exec-mcp-reader".to_owned())
            .spawn(move || read_replies(input, lines, &reader_state, &reader_output))
            .map_err(|_| Refusal::Unreachable)?;
        Ok(Self { stream, state })
    }

    pub(crate) fn is_alive(&self) -> bool {
        lock(&self.state).alive
    }

    /// Register a request whose reply must reach the agent. `false` when the
    /// link already died: the caller answers it instead.
    pub(crate) fn expect_reply(&self, id: &Value, tool_call: bool) -> bool {
        let mut state = lock(&self.state);
        if state.alive {
            state
                .pending
                .insert(jsonrpc::id_key(id), (id.clone(), tool_call));
        }
        state.alive
    }

    /// Take back a request that could not be sent. `true` if it was still
    /// pending, so the caller (not the reader) must answer it.
    pub(crate) fn withdraw(&self, id: &Value) -> bool {
        lock(&self.state)
            .pending
            .remove(&jsonrpc::id_key(id))
            .is_some()
    }

    /// Routes one reply to the relay, never to the client. An unknown response
    /// is discarded after timeout, so a late reply cannot leak out.
    pub(crate) fn own_request(
        &mut self,
        id: &Value,
        method: &str,
        params: Value,
        deadline: Instant,
    ) -> Option<Value> {
        let key = jsonrpc::id_key(id);
        let (reply, answer) = mpsc::channel();
        {
            let mut state = lock(&self.state);
            if !state.alive {
                return None;
            }
            state.probes.insert(key.clone(), reply);
        }
        let result = self
            .send(&jsonrpc::request(id, method, params), deadline)
            .ok()
            .and_then(|()| {
                answer
                    .recv_timeout(socket_deadline::remaining(deadline).ok()?)
                    .ok()
            });
        lock(&self.state).probes.remove(&key);
        result
    }

    pub(crate) fn send_line(&mut self, line: &[u8]) -> io::Result<()> {
        self.send_line_until(line, Instant::now() + WRITE_TIMEOUT)
    }

    pub(crate) fn send_line_until(&mut self, line: &[u8], deadline: Instant) -> io::Result<()> {
        let mut framed = Vec::with_capacity(line.len() + 1);
        framed.extend_from_slice(line);
        framed.push(b'\n');
        Writer(&self.stream, deadline.min(Instant::now() + WRITE_TIMEOUT)).write_all(&framed)
    }

    pub(crate) fn send(&mut self, message: &Value, deadline: Instant) -> io::Result<()> {
        write_line(&mut Writer(&self.stream, deadline), message)
    }
}

impl Drop for Link {
    fn drop(&mut self) {
        let _ = self.stream.shutdown(Shutdown::Both);
    }
}

/// Deliver the hub's replies and notifications to the agent until the link
/// closes, then answer everything still pending so no request is left hanging.
fn read_replies(
    mut input: BufReader<Reader>,
    mut lines: LineReader,
    state: &Mutex<State>,
    output: &Output,
) {
    loop {
        let bytes = match lines.read(&mut input) {
            Ok(Line::Message(bytes)) => bytes,
            Ok(Line::TooLarge) => continue,
            Ok(Line::Eof) | Err(_) => break,
        };
        match jsonrpc::parse(&bytes) {
            Ok(Incoming::Response { id }) => {
                let key = jsonrpc::id_key(&id);
                let (probe, pending) = {
                    let mut state = lock(state);
                    (
                        state.probes.remove(&key),
                        state.pending.remove(&key).is_some(),
                    )
                };
                if let Some(probe) = probe {
                    if let Ok(reply) = serde_json::from_slice(&bytes) {
                        let _ = probe.send(reply);
                    }
                } else if pending {
                    output.write_raw(&bytes);
                }
            }
            Ok(Incoming::Notification { .. }) => output.write_raw(&bytes),
            // The hub sends no requests, and nothing else is a message.
            Ok(Incoming::Request { .. }) | Err(_) => {}
        }
    }
    let abandoned: Vec<_> = {
        let mut state = lock(state);
        state.alive = false;
        // Dropping the senders wakes any probe at once instead of at its deadline.
        state.probes.clear();
        state.pending.drain().map(|(_, pending)| pending).collect()
    };
    for (id, tool_call) in abandoned {
        output.write_value(&offline::abandoned(&id, tool_call));
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

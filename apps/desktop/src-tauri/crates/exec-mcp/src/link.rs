//! One connection to the hub, and the thread that reads its replies.

use std::collections::HashMap;
use std::io::{self, BufReader, Write};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;

use exec_mcp_protocol::framing::{write_line, Line, LineReader};
use exec_mcp_protocol::hello::{HelloFrame, HELLO_VERSION};
use exec_mcp_protocol::jsonrpc::{self, Incoming};
use exec_mcp_protocol::limits::{HELLO_TIMEOUT, WRITE_TIMEOUT};
use exec_mcp_protocol::tool::ToolError;
use serde_json::Value;

use crate::offline;
use crate::output::Output;

/// Ids the stub uses for its own requests; their replies never reach the agent.
pub(crate) const OWN_ID_PREFIX: &str = "exec-mcp:";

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
}

impl Link {
    pub(crate) fn open(path: &Path, output: &Output) -> Result<Self, Refusal> {
        let stream = UnixStream::connect(path).map_err(|_| Refusal::Unreachable)?;
        let mut input = BufReader::new(stream.try_clone().map_err(|_| Refusal::Unreachable)?);
        let mut lines = LineReader::default();
        handshake(&stream, &mut input, &mut lines)?;
        stream
            .set_read_timeout(None)
            .map_err(|_| Refusal::Unreachable)?;

        let state = Arc::new(Mutex::new(State {
            alive: true,
            pending: HashMap::new(),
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

    pub(crate) fn send_line(&mut self, line: &[u8]) -> io::Result<()> {
        let mut framed = Vec::with_capacity(line.len() + 1);
        framed.extend_from_slice(line);
        framed.push(b'\n');
        self.stream.write_all(&framed)?;
        self.stream.flush()
    }

    pub(crate) fn send(&mut self, message: &Value) -> io::Result<()> {
        write_line(&mut self.stream, message)
    }
}

impl Drop for Link {
    fn drop(&mut self) {
        let _ = self.stream.shutdown(Shutdown::Both);
    }
}

fn handshake(
    stream: &UnixStream,
    input: &mut BufReader<UnixStream>,
    lines: &mut LineReader,
) -> Result<(), Refusal> {
    let unreachable = |_| Refusal::Unreachable;
    stream
        .set_write_timeout(Some(WRITE_TIMEOUT))
        .map_err(unreachable)?;
    stream
        .set_read_timeout(Some(HELLO_TIMEOUT))
        .map_err(unreachable)?;
    let project_id = std::env::var("EXEC_PROJECT_ID")
        .ok()
        .or_else(|| std::env::var("EXEC_MCP_PROJECT_ID").ok())
        .filter(|s| !s.trim().is_empty());
    let workspace_path = std::env::var("EXEC_WORKSPACE_PATH")
        .ok()
        .or_else(|| std::env::var("EXEC_MCP_WORKSPACE_PATH").ok())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            std::env::current_dir()
                .ok()
                .and_then(|p| p.to_str().map(String::from))
        });
    let harness_id = std::env::var("EXEC_HARNESS_ID")
        .ok()
        .filter(|id| !id.trim().is_empty());
    let hello = HelloFrame::Hello {
        v: HELLO_VERSION,
        token: None,
        client: Some(concat!("exec-mcp/", env!("CARGO_PKG_VERSION")).to_owned()),
        project_id,
        workspace_path,
        harness_id,
    };
    write_line(&mut &*stream, &hello).map_err(unreachable)?;
    let Line::Message(reply) = lines.read(input).map_err(unreachable)? else {
        return Err(Refusal::Unreachable);
    };
    match serde_json::from_slice::<HelloFrame>(&reply) {
        Ok(HelloFrame::Welcome { v: HELLO_VERSION }) => Ok(()),
        Ok(HelloFrame::Rejected { code, message }) => {
            Err(Refusal::Rejected(ToolError::new(code, message)))
        }
        _ => Err(Refusal::Unreachable),
    }
}

/// Deliver the hub's replies and notifications to the agent until the link
/// closes, then answer everything still pending so no request is left hanging.
fn read_replies(
    mut input: BufReader<UnixStream>,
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
                let own = id.as_str().is_some_and(|id| id.starts_with(OWN_ID_PREFIX));
                if !own && lock(state).pending.remove(&jsonrpc::id_key(&id)).is_some() {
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

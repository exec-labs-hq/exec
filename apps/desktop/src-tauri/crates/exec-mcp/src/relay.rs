//! The agent-facing loop: forward to the hub when it is there, answer when not.
//!
//! ```text
//!   agent line ─▶ hub reachable? ── yes ─▶ forward; the reader relays the reply
//!                      │
//!                      └─ no ──▶ offline answer (initialize, empty list, retryable error)
//!   hub appears later ─▶ replay the agent's initialize ─▶ tell the agent tools changed
//!   Canvas request, app closed ─▶ start Exec, wait for its tools ─▶ forward (see `ready`)
//! ```

use std::io::{BufRead, ErrorKind, Write};
use std::path::Path;
use std::time::Instant;

use exec_mcp_protocol::framing::{Line, LineReader};
use exec_mcp_protocol::jsonrpc::{self, code, Incoming, Invalid};
use exec_mcp_protocol::tool::ToolError;
use serde_json::Value;

use crate::auto_launch::AutoLaunch;
use crate::link::{Link, OWN_ID_PREFIX};
use crate::mode::RelayMode;
use crate::offline;
use crate::output::Output;

/// Relay `input` (the agent's requests) to the hub at `socket`, and replies
/// back to `output`, until the agent closes its side. With no `socket`, every
/// request is answered offline.
pub fn relay(
    socket: Option<&Path>,
    input: impl BufRead,
    output: impl Write + Send + 'static,
) -> Result<(), String> {
    relay_with_mode(socket, input, output, RelayMode::Ordinary)
}

pub(crate) fn relay_with_mode(
    socket: Option<&Path>,
    input: impl BufRead,
    output: impl Write + Send + 'static,
    mode: RelayMode,
) -> Result<(), String> {
    relay_with_launch(socket, input, output, mode, None)
}

/// As `relay_with_mode`, and with `auto_launch` the relay also starts Exec when a
/// request needs its Canvas tools and they are not there.
pub(crate) fn relay_with_launch(
    socket: Option<&Path>,
    mut input: impl BufRead,
    output: impl Write + Send + 'static,
    mode: RelayMode,
    auto_launch: Option<AutoLaunch>,
) -> Result<(), String> {
    mode.validate()?;
    let mut relay = Relay {
        mode,
        socket,
        output: Output::new(output),
        link: None,
        initialize: None,
        initialized: false,
        announce: false,
        why: offline::exec_unavailable(),
        next_attempt: Instant::now(),
        verified_waiting: false,
        own_requests: 0,
        auto_launch,
    };
    let mut lines = LineReader::default();
    while !relay.output.has_failed() {
        match lines.read(&mut input) {
            Ok(Line::Message(bytes)) => relay.handle(&bytes),
            Ok(Line::TooLarge) => relay.fail(
                &Value::Null,
                code::INVALID_REQUEST,
                "The message is too large.",
            ),
            Ok(Line::Eof) => break,
            Err(error) if error.kind() == ErrorKind::Interrupted => {}
            Err(error) => return Err(format!("could not read from the agent: {error}")),
        }
    }
    Ok(())
}

mod connection;
mod ready;

struct Relay<'a> {
    mode: RelayMode,
    socket: Option<&'a Path>,
    output: Output,
    link: Option<Link>,
    /// The agent's `initialize` params, replayed to every new hub session.
    initialize: Option<Value>,
    /// Whether the agent sent `notifications/initialized`.
    initialized: bool,
    /// The agent's view of the tool list may be stale: say so once reconnected.
    announce: bool,
    /// Why the hub is unavailable, for offline tool-call answers.
    why: ToolError,
    next_attempt: Instant,
    verified_waiting: bool,
    own_requests: u64,
    /// Present only for a connection approved for Canvas or video tools.
    auto_launch: Option<AutoLaunch>,
}

impl Relay<'_> {
    fn handle(&mut self, bytes: &[u8]) {
        if bytes.iter().all(u8::is_ascii_whitespace) {
            return;
        }
        match jsonrpc::parse(bytes) {
            Ok(Incoming::Request { id, method, params }) => {
                if id.as_str().is_some_and(|id| id.starts_with(OWN_ID_PREFIX)) {
                    self.fail(&id, code::INVALID_REQUEST, "That request id is reserved.");
                    return;
                }
                let startup_deadline = if self.needs_canvas_tools(&method, &params) {
                    match self.ensure_canvas_tools(method == "tools/list") {
                        Ok(deadline) => deadline,
                        Err(failure) => {
                            self.output
                                .write_value(&failure.answer(&id, &method, &params));
                            return;
                        }
                    }
                } else {
                    None
                };
                let initialize = method == "initialize";
                if initialize {
                    self.initialize = Some(params.clone());
                }
                if !self.forward_request(bytes, &id, &method, initialize, startup_deadline) {
                    self.announce |= matches!(method.as_str(), "initialize" | "tools/list");
                    self.output
                        .write_value(&offline::answer(&id, &method, &params, &self.why));
                }
            }
            Ok(Incoming::Notification { method, .. }) => {
                if method == "notifications/initialized" {
                    self.initialized = true;
                }
                self.forward_other(bytes);
            }
            Ok(Incoming::Response { .. }) => self.forward_other(bytes),
            Err(Invalid::NotJson) => self.fail(
                &Value::Null,
                code::PARSE_ERROR,
                "The message is not valid JSON.",
            ),
            Err(Invalid::NotMessage { id }) => self.fail(
                &id.unwrap_or(Value::Null),
                code::INVALID_REQUEST,
                "The message is not a single JSON-RPC 2.0 message.",
            ),
        }
    }

    /// `true` when the hub now owns the reply (or already gave it).
    fn forward_request(
        &mut self,
        bytes: &[u8],
        id: &Value,
        method: &str,
        initialize: bool,
        startup_deadline: Option<Instant>,
    ) -> bool {
        // Startup already admitted and probed this exact link.
        if startup_deadline.is_none() && !self.connect(initialize) {
            return false;
        }
        let Some(link) = self.link.as_mut() else {
            return false;
        };
        if !link.expect_reply(id, method == "tools/call") {
            self.lost_link();
            return false;
        }
        let sent = match startup_deadline {
            Some(deadline) => link.send_line_until(bytes, deadline),
            None => link.send_line(bytes),
        };
        if sent.is_ok() {
            return true;
        }
        let still_mine = link.withdraw(id);
        self.lost_link();
        // If the reader already abandoned it, the agent has its answer.
        !still_mine
    }

    fn forward_other(&mut self, bytes: &[u8]) {
        let alive = self.link.as_ref().is_some_and(Link::is_alive);
        if alive
            && self
                .link
                .as_mut()
                .is_some_and(|link| link.send_line(bytes).is_err())
        {
            self.lost_link();
        }
    }

    fn fail(&self, id: &Value, code: i64, message: &str) {
        self.output
            .write_value(&jsonrpc::failure(id, code, message));
    }
}

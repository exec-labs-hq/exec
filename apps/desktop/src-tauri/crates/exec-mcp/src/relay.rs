//! The agent-facing loop: forward to the hub when it is there, answer when not.
//!
//! ```text
//!   agent line ─▶ hub reachable? ── yes ─▶ forward; the reader relays the reply
//!                      │
//!                      └─ no ──▶ offline answer (initialize, empty list, retryable error)
//!   hub appears later ─▶ replay the agent's initialize ─▶ tell the agent tools changed
//! ```

use std::io::{BufRead, ErrorKind, Write};
use std::path::Path;
use std::time::{Duration, Instant};

use exec_mcp_protocol::framing::{Line, LineReader};
use exec_mcp_protocol::jsonrpc::{self, code, Incoming, Invalid};
use exec_mcp_protocol::tool::ToolError;
use serde_json::{json, Value};

use crate::link::{Link, Refusal, OWN_ID_PREFIX};
use crate::mode::RelayMode;
use crate::offline;
use crate::output::Output;

/// The least time between two attempts to reach an unreachable hub.
const RETRY_AFTER: Duration = Duration::from_secs(1);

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
    mut input: impl BufRead,
    output: impl Write + Send + 'static,
    mode: RelayMode,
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
        own_requests: 0,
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
    own_requests: u64,
}

impl Relay<'_> {
    fn handle(&mut self, bytes: &[u8]) {
        if bytes.iter().all(u8::is_ascii_whitespace) {
            return;
        }
        match jsonrpc::parse(bytes) {
            Ok(Incoming::Request { id, method, params }) => {
                let initialize = method == "initialize";
                if initialize {
                    self.initialize = Some(params.clone());
                }
                if !self.forward_request(bytes, &id, &method, initialize) {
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
    ) -> bool {
        if !self.connect(initialize) {
            return false;
        }
        let Some(link) = self.link.as_mut() else {
            return false;
        };
        if !link.expect_reply(id, method == "tools/call") {
            self.lost_link();
            return false;
        }
        if link.send_line(bytes).is_ok() {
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

    /// Make sure a live link exists, opening one (at most once per
    /// `RETRY_AFTER`) and replaying the agent's handshake on it.
    fn connect(&mut self, initialize: bool) -> bool {
        if self.link.as_ref().is_some_and(Link::is_alive) {
            return true;
        }
        if self.link.take().is_some() {
            self.announce = true;
        }
        if Instant::now() < self.next_attempt {
            return false;
        }
        self.next_attempt = Instant::now() + RETRY_AFTER;
        let Some(socket) = self.socket else {
            return false;
        };
        let mut link = match Link::open(socket, &self.output, &self.mode) {
            Ok(link) => link,
            Err(Refusal::Unreachable) => {
                self.why = offline::exec_unavailable();
                return false;
            }
            Err(Refusal::Rejected(why)) => {
                self.why = why;
                return false;
            }
        };
        if !initialize && self.replay_handshake(&mut link).is_err() {
            return false;
        }
        self.link = Some(link);
        self.why = offline::exec_unavailable();
        if self.announce && !initialize && self.initialize.is_some() {
            self.announce = false;
            self.output.write_value(&jsonrpc::notification(
                "notifications/tools/list_changed",
                json!({}),
            ));
        }
        true
    }

    fn replay_handshake(&mut self, link: &mut Link) -> std::io::Result<()> {
        let Some(params) = self.initialize.clone() else {
            return Ok(());
        };
        self.own_requests += 1;
        let id = json!(format!("{OWN_ID_PREFIX}{}", self.own_requests));
        link.send(&jsonrpc::request(&id, "initialize", params))?;
        if self.initialized {
            link.send(&jsonrpc::notification(
                "notifications/initialized",
                json!({}),
            ))?;
        }
        Ok(())
    }

    fn lost_link(&mut self) {
        self.link = None;
        self.announce = true;
    }

    fn fail(&self, id: &Value, code: i64, message: &str) {
        self.output
            .write_value(&jsonrpc::failure(id, code, message));
    }
}

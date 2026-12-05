use std::time::{Duration, Instant};

use exec_mcp_protocol::jsonrpc;
use exec_mcp_protocol::limits::HELLO_TIMEOUT;
use exec_mcp_protocol::tool::ErrorCode;
use serde_json::{json, Value};

use super::Relay;
use crate::link::{Link, Refusal, OWN_ID_PREFIX};
use crate::offline;

const RETRY_AFTER: Duration = Duration::from_secs(1);

impl Relay<'_> {
    /// Make sure a live link exists, opening one (at most once per
    /// `RETRY_AFTER`) and replaying the agent's handshake on it.
    pub(super) fn connect(&mut self, initialize: bool) -> bool {
        self.connect_until(initialize, Instant::now() + Duration::from_secs(10))
    }

    pub(super) fn connect_until(&mut self, initialize: bool, deadline: Instant) -> bool {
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
        self.verified_waiting = false;
        let mut link = match Link::open(socket, &self.output, &self.mode, deadline) {
            Ok(link) => link,
            Err(Refusal::Unreachable) => {
                self.why = offline::exec_unavailable();
                return false;
            }
            Err(Refusal::Rejected(why)) => {
                self.verified_waiting = why.code == ErrorCode::ExecUnavailable;
                self.why = why;
                return false;
            }
        };
        if !initialize && self.replay_handshake(&mut link, deadline).is_err() {
            self.why = offline::exec_unavailable();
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

    fn replay_handshake(&mut self, link: &mut Link, deadline: Instant) -> std::io::Result<()> {
        let Some(params) = self.initialize.clone() else {
            return Ok(());
        };
        let id = self.own_id();
        let deadline = deadline.min(Instant::now() + HELLO_TIMEOUT);
        if !link
            .own_request(&id, "initialize", params, deadline)
            .is_some_and(|reply| reply.get("result").is_some())
        {
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        if self.initialized {
            link.send(
                &jsonrpc::notification("notifications/initialized", json!({})),
                deadline,
            )?;
        }
        Ok(())
    }

    pub(super) fn own_id(&mut self) -> Value {
        self.own_requests += 1;
        json!(format!("{OWN_ID_PREFIX}{}", self.own_requests))
    }

    pub(super) fn lost_link(&mut self) {
        self.link = None;
        self.announce = true;
    }
}

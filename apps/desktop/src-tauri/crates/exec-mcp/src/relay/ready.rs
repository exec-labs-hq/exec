//! Wait for the app's tool provider before serving a request that needs it.

use std::thread;
use std::time::{Duration, Instant};

use exec_mcp_protocol::external::APP_READY_METHOD;
use exec_mcp_protocol::jsonrpc::{self, code};
use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use serde_json::{json, Value};

use super::Relay;
use crate::auto_launch::AutoLaunch;
use crate::link::Link;
use crate::offline;

const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const FORWARD_RESERVE: Duration = Duration::from_millis(250);

pub(super) enum StartupFailure {
    Offline(ToolError),
    Hub(ToolError),
}

impl StartupFailure {
    pub(super) fn answer(self, id: &Value, method: &str, params: &Value) -> Value {
        match self {
            Self::Hub(why) if method == "tools/list" => {
                jsonrpc::failure(id, code::UNAVAILABLE, &why.message)
            }
            Self::Offline(why) | Self::Hub(why) => offline::answer(id, method, params, &why),
        }
    }
}

impl Relay<'_> {
    pub(super) fn needs_canvas_tools(&self, method: &str, params: &Value) -> bool {
        self.initialize.is_some()
            && self.auto_launch.is_some()
            && match method {
                "tools/list" => true,
                "tools/call" => params
                    .get("name")
                    .and_then(Value::as_str)
                    .is_some_and(AutoLaunch::serves),
                _ => false,
            }
    }

    pub(super) fn ensure_canvas_tools(
        &mut self,
        listing: bool,
    ) -> Result<Option<Instant>, StartupFailure> {
        let Some(mut auto) = self.auto_launch.take() else {
            return Ok(None);
        };
        let result = self.wait_for_canvas_tools(&mut auto, listing).map(Some);
        self.auto_launch = Some(auto);
        result
    }

    fn wait_for_canvas_tools(
        &mut self,
        auto: &mut AutoLaunch,
        listing: bool,
    ) -> Result<Instant, StartupFailure> {
        let backing_off = auto.backing_off();
        let budget = if backing_off {
            PROBE_TIMEOUT
        } else {
            auto.wait
        };
        let deadline = Instant::now() + budget;
        let probe_end = deadline - FORWARD_RESERVE.min(budget / 4);
        let mut unavailable = offline::exec_starting();
        // A transient socket failure does not erase the hub's last verified
        // startup status. Only the current attempt may authorize a launch.
        let mut pending_native = false;
        while Instant::now() < probe_end {
            self.next_attempt = Instant::now();
            let connected = self.connect_until(false, probe_end);
            let readiness = if connected {
                pending_native = false;
                self.app_ready(probe_end)
            } else if self.why.code != ErrorCode::ExecUnavailable {
                return Err(StartupFailure::Hub(self.why.clone()));
            } else {
                pending_native |= self.verified_waiting;
                None
            };
            if readiness == Some(true) {
                return Ok(deadline);
            }
            if backing_off || Instant::now() >= probe_end {
                break;
            }
            if (!connected || readiness == Some(false)) && auto.launch_due() {
                if !connected
                    && !self.verified_waiting
                    && !auto.authorize_cold_start(&self.mode, probe_end)
                {
                    return Err(StartupFailure::Offline(offline::unverified_connection()));
                }
                if !auto.launch(probe_end) {
                    unavailable = offline::exec_unavailable();
                    break;
                }
            }
            thread::sleep(
                auto.poll
                    .min(probe_end.saturating_duration_since(Instant::now())),
            );
        }
        if !backing_off && Instant::now() >= probe_end {
            auto.gave_up();
        }
        if listing && self.link.as_ref().is_some_and(Link::is_alive) {
            // The daemon can still advertise other approved tools while the app is closed.
            return Ok(deadline);
        }
        if pending_native {
            return Err(StartupFailure::Hub(unavailable));
        }
        Err(StartupFailure::Offline(unavailable))
    }

    fn app_ready(&mut self, deadline: Instant) -> Option<bool> {
        let id = self.own_id();
        let deadline = deadline.min(Instant::now() + PROBE_TIMEOUT);
        self.link
            .as_mut()?
            .own_request(&id, APP_READY_METHOD, json!({}), deadline)?
            .pointer("/result/ready")?
            .as_bool()
    }
}

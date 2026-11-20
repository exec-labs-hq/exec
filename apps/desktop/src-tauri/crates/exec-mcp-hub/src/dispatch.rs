//! Running `tools/call`: admit, route, enforce the deadline, reply once.
//!
//! ```text
//!   reader ─▶ validate ─▶ policy ─▶ session slot ─▶ gate ─┬─▶ worker: provider.call
//!                                                         └─▶ waiter: deadline ─▶ reply
//! ```
//!
//! The reader never blocks on a provider. The waiter answers at the deadline
//! even if the provider has not returned; the worker keeps its gate permit
//! until it does, so a stuck provider degrades to `busy`, never to a pile-up.

use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Instant;

use exec_mcp_protocol::jsonrpc::{self, code};
use exec_mcp_protocol::limits::MAX_IN_FLIGHT_PER_SESSION;
use exec_mcp_protocol::tool::{call_result, ErrorCode, ToolDescriptor, ToolError, ToolOutcome};
use serde_json::{json, Value};

use crate::authority::CapabilityAuthority;
use crate::decorator::Trailer;
#[cfg(test)]
pub(crate) use crate::dispatch_policy::permits;
use crate::dispatch_policy::permits_with_authority;
use crate::limits::{lock, Gate};
use crate::outbox::Outbox;
use crate::provider::{Principal, Provider, ToolCall};
use crate::registry::Registry;

static NEXT_CALL: AtomicU64 = AtomicU64::new(1);

/// What one session's calls share.
pub(crate) struct Calls {
    /// This session's id, carried on every call it makes.
    pub(crate) session: String,
    pub(crate) registry: Arc<Registry>,
    pub(crate) gate: Arc<Gate>,
    pub(crate) principal: Principal,
    authority: Option<Arc<dyn CapabilityAuthority>>,
    pub(crate) outbox: Arc<Outbox>,
    in_flight: Mutex<HashMap<String, InFlight>>,
    trailer: Trailer,
}

struct InFlight {
    call_id: String,
    provider: Arc<dyn Provider>,
    cancelled: Arc<AtomicBool>,
}

impl Calls {
    pub(crate) fn new(
        session: String,
        registry: Arc<Registry>,
        gate: Arc<Gate>,
        principal: Principal,
        authority: Option<Arc<dyn CapabilityAuthority>>,
        outbox: Arc<Outbox>,
    ) -> Arc<Self> {
        Arc::new(Self {
            session,
            registry,
            gate,
            principal,
            authority,
            outbox,
            in_flight: Mutex::new(HashMap::new()),
            trailer: Trailer::default(),
        })
    }

    pub(crate) fn call(self: &Arc<Self>, id: Value, params: &Value) {
        let Some(name) = params.get("name").and_then(Value::as_str) else {
            return self.fail(&id, code::INVALID_PARAMS, "A tool name is required.");
        };
        let arguments = match params.get("arguments") {
            None | Some(Value::Null) => json!({}),
            Some(arguments) if arguments.is_object() => arguments.clone(),
            Some(_) => {
                return self.fail(
                    &id,
                    code::INVALID_PARAMS,
                    "Tool arguments must be an object.",
                )
            }
        };
        let Some((provider, tool)) = self.registry.resolve(name) else {
            return self.fail(&id, code::INVALID_PARAMS, &format!("Unknown tool: {name}"));
        };
        if !permits_with_authority(&self.principal, &tool, self.authority.as_deref())
            || !crate::dispatch_policy::permits_canvas_extension(
                &self.principal,
                name,
                &arguments,
                self.authority.as_deref(),
            )
            || !self.still_authorized()
        {
            return self.reply(&id, &Err(refused(ErrorCode::NotAllowed)));
        }
        self.start(id, provider, tool, arguments);
    }

    /// A conversation's capability can be revoked while its session is open.
    /// Every call asks again, so a closed session stops being able to act.
    pub(crate) fn still_authorized(&self) -> bool {
        crate::dispatch_policy::authorized(&self.principal, self.authority.as_deref())
    }

    /// `notifications/cancelled`: stop the call and never answer it.
    pub(crate) fn cancel(&self, params: &Value) {
        let Some(id) = params.get("requestId") else {
            return;
        };
        if let Some(call) = lock(&self.in_flight).get(&jsonrpc::id_key(id)) {
            call.cancelled.store(true, Ordering::Release);
            call.provider.cancel(&call.call_id);
        }
    }

    /// The session ended: cancel everything it started.
    pub(crate) fn cancel_all(&self) {
        for call in lock(&self.in_flight).values() {
            call.cancelled.store(true, Ordering::Release);
            call.provider.cancel(&call.call_id);
        }
    }

    fn start(
        self: &Arc<Self>,
        id: Value,
        provider: Arc<dyn Provider>,
        tool: ToolDescriptor,
        arguments: Value,
    ) {
        let key = jsonrpc::id_key(&id);
        let call_id = format!("call-{}", NEXT_CALL.fetch_add(1, Ordering::Relaxed));
        let cancelled = Arc::new(AtomicBool::new(false));
        {
            let mut in_flight = lock(&self.in_flight);
            if in_flight.contains_key(&key) {
                drop(in_flight);
                let message = "A request with this id is already running.";
                return self.fail(&id, code::INVALID_REQUEST, message);
            }
            if in_flight.len() >= MAX_IN_FLIGHT_PER_SESSION {
                drop(in_flight);
                return self.reply(&id, &Err(refused(ErrorCode::Busy)));
            }
            in_flight.insert(
                key.clone(),
                InFlight {
                    call_id: call_id.clone(),
                    provider: provider.clone(),
                    cancelled: cancelled.clone(),
                },
            );
        }
        let Some(permit) = self.gate.admit(&self.session, &tool) else {
            self.forget(&key, &call_id);
            return self.reply(&id, &Err(refused(ErrorCode::Busy)));
        };

        let deadline = Instant::now() + tool.timeout();
        let (done, outcome) = mpsc::sync_channel::<ToolOutcome>(1);
        let calls = self.clone();
        let waiter_provider = provider.clone();
        let waiter_call_id = call_id.clone();
        let (waiter_key, waiter_id) = (key.clone(), id.clone());
        let provider_cancelled = cancelled.clone();
        let waiter = thread::Builder::new()
            .name("mcp-call-wait".to_owned())
            .spawn(move || {
                let wait = deadline.saturating_duration_since(Instant::now());
                let result = match outcome.recv_timeout(wait) {
                    Ok(result) => result,
                    Err(RecvTimeoutError::Timeout) => {
                        waiter_provider.cancel(&waiter_call_id);
                        Err(ToolError::new(
                            ErrorCode::Timeout,
                            "The tool did not finish in time.",
                        ))
                    }
                    Err(RecvTimeoutError::Disconnected) => Err(ToolError::new(
                        ErrorCode::Internal,
                        "The tool stopped unexpectedly.",
                    )),
                };
                calls.forget(&waiter_key, &waiter_call_id);
                if !cancelled.load(Ordering::Acquire) {
                    calls.reply(&waiter_id, &result);
                }
            });
        if waiter.is_err() {
            self.forget(&key, &call_id);
            return self.reply(&id, &Err(refused(ErrorCode::Busy)));
        }

        let call = ToolCall {
            call_id,
            session: self.session.clone(),
            tool: tool.name,
            principal: self.principal.clone(),
            arguments,
            deadline,
        };
        // If this spawn fails, `done` is dropped and the waiter answers.
        let _ = thread::Builder::new()
            .name("mcp-call".to_owned())
            .spawn(move || {
                let _permit = permit;
                let result = catch_unwind(AssertUnwindSafe(|| {
                    provider.call_with_cancellation(call, provider_cancelled)
                }))
                .unwrap_or_else(|_| {
                    Err(ToolError::new(
                        ErrorCode::Internal,
                        "The tool failed unexpectedly.",
                    ))
                });
                let _ = done.send(result);
            });
    }

    fn forget(&self, key: &str, call_id: &str) {
        let mut in_flight = lock(&self.in_flight);
        if in_flight
            .get(key)
            .is_some_and(|call| call.call_id == call_id)
        {
            in_flight.remove(key);
        }
    }

    fn reply(&self, id: &Value, outcome: &ToolOutcome) {
        let mut result = call_result(outcome);
        self.trailer
            .decorate(self.authority.as_deref(), &self.principal, &mut result);
        self.outbox.send(jsonrpc::success(id, result));
    }

    fn fail(&self, id: &Value, code: i64, message: &str) {
        self.outbox.send(jsonrpc::failure(id, code, message));
    }
}

fn refused(code: ErrorCode) -> ToolError {
    let message = match code {
        ErrorCode::Busy => "Exec is busy with other tool calls. Wait a few seconds, then call again. Do not send calls in parallel.",
        ErrorCode::NotAllowed => "This tool is not available to this session.",
        _ => "This tool call could not start.",
    };
    ToolError::new(code, message)
}

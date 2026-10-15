use super::{app_closed, lock, AppLink, PendingCall, TrustedToolCall, PROVIDER_ID};
use crate::wire::ServerTransportFrame;
use exec_mcp_hub::{Provider, ToolCall};
use exec_mcp_protocol::tool::{ErrorCode, ToolDescriptor, ToolError, ToolOutcome};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::Instant;

impl Provider for AppLink {
    fn id(&self) -> &str {
        PROVIDER_ID
    }

    fn catalog(&self) -> Vec<ToolDescriptor> {
        self.tools.clone()
    }

    fn instructions(&self) -> Option<String> {
        self.instructions.clone()
    }

    fn call(&self, call: ToolCall) -> ToolOutcome {
        let metadata = self.metadata(&call.session);
        let Some(record) =
            TrustedToolCall::from_call(&call, self.accounts.as_ref(), metadata.clone())
        else {
            return Err(ToolError::new(
                ErrorCode::NotAllowed,
                "This session's access is not valid.",
            ));
        };
        if record.context.is_some() && self.metadata(&call.session) != metadata {
            return Err(ToolError::new(
                ErrorCode::NotAllowed,
                "This session's access is not valid.",
            ));
        }
        let remaining = call.deadline.saturating_duration_since(Instant::now());
        let (waiter, outcome) = mpsc::sync_channel(1);
        {
            let mut pending = lock(&self.pending);
            if !pending.open {
                return Err(app_closed());
            }
            if pending.calls.len() >= 64 || pending.calls.contains_key(&call.call_id) {
                return Err(ToolError::new(
                    ErrorCode::Busy,
                    "The Exec app is busy. Try again shortly.",
                ));
            }
            pending.calls.insert(
                call.call_id.clone(),
                PendingCall {
                    record: record.clone(),
                    waiter,
                },
            );
        }
        let frame = ServerTransportFrame::ToolCall {
            call_id: call.call_id.clone(),
            session: call.session,
            tool: call.tool,
            arguments: call.arguments,
            timeout_ms: u64::try_from(remaining.as_millis()).unwrap_or(u64::MAX),
            context: record.context.map(Box::new),
        };
        if !self.channel.send(frame) {
            self.forget(&call.call_id);
            return Err(ToolError::new(
                ErrorCode::Busy,
                "The Exec app is busy. Try again shortly.",
            ));
        }
        match outcome.recv_timeout(remaining) {
            Ok(outcome) => outcome,
            Err(RecvTimeoutError::Timeout) => {
                self.forget(&call.call_id);
                Err(ToolError::new(
                    ErrorCode::Timeout,
                    "The Exec app did not finish in time.",
                ))
            }
            Err(RecvTimeoutError::Disconnected) => Err(app_closed()),
        }
    }

    /// The app has no way to stop a running browser action; forgetting the
    /// call makes its late result harmless.
    fn cancel(&self, call_id: &str) {
        self.forget(call_id);
    }

    /// Terminal session release uses the dedicated bounded path. If that path
    /// cannot admit the frame, its connection closes and the app reconciles
    /// every agent session it owns.
    // Admission is read from the Registry, including sessions predating attach.
    fn session_started(
        &self,
        _session: &str,
        _project: Option<&str>,
        _workspace: Option<&str>,
        _harness: Option<&str>,
    ) {
    }

    fn session_ended(&self, session: &str) {
        let _ = self.channel.send_session_ended(session.to_owned());
    }
}

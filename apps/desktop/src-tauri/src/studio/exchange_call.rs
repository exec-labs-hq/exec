use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use serde_json::Value;
use tokio::sync::oneshot;

use super::{
    blobs::BlobExchange,
    deadline::Deadline,
    exchange_marker,
    exchange_record::{Phase, Record},
    fonts::ScannedFonts,
    host::{errors, CallFailure, Connection, RequestTicket},
    state::Project,
};

pub(crate) struct PreparedCall {
    pub(super) exchange: Arc<BlobExchange>,
    pub(super) project: Option<Arc<Project>>,
    pub(super) fonts: Option<Arc<ScannedFonts>>,
    pub(super) connection: Arc<Connection>,
    pub(super) request_id: u64,
    pub(super) operation: String,
    pub(super) value: Option<Value>,
    pub(super) deadline: Deadline,
    pub(super) file: Option<Arc<Record>>,
}

pub(crate) struct CallWaiter {
    connection: Arc<Connection>,
    until: Instant,
    reply: Reply,
}

pub(crate) struct PreparedFontCall(pub(super) PreparedCall);

impl PreparedFontCall {
    pub(crate) fn dispatch(self) -> Result<CallWaiter, ServiceError> {
        self.0.dispatch()
    }
}

enum Reply {
    Inline(RequestTicket),
    File(oneshot::Receiver<Result<Value, CallFailure>>),
}

impl PreparedCall {
    /// Caller must repeat its exact Console/MCP authority after preparation.
    pub(crate) fn dispatch(mut self) -> Result<CallWaiter, ServiceError> {
        if let Some(project) = &self.project {
            exchange_marker::require_project(project, &self.connection)?;
        } else if self.fonts.is_none()
            || !self
                .connection
                .alive
                .load(std::sync::atomic::Ordering::Acquire)
        {
            return Err(errors::unavailable());
        }
        let duration = self.deadline.remaining(Duration::from_secs(30))?;
        let until = self.deadline.0.min(Instant::now() + duration);
        let value = self.value.take().ok_or_else(errors::invalid)?;
        let reply = if let Some(row) = &self.file {
            let mut state = row.state.lock().map_err(|_| errors::unavailable())?;
            if !matches!(state.phase, Phase::Prepared) {
                return Err(errors::unavailable());
            }
            let ticket =
                self.connection
                    .request(self.request_id, &self.operation, value, duration)?;
            let (sender, receiver) = oneshot::channel();
            state.sender = Some(sender);
            state.phase = Phase::Accepted(ticket);
            self.exchange.wake.notify_one();
            Reply::File(receiver)
        } else {
            Reply::Inline(self.connection.request(
                self.request_id,
                &self.operation,
                value,
                duration,
            )?)
        };
        Ok(CallWaiter {
            connection: self.connection.clone(),
            until,
            reply,
        })
    }
}

impl Drop for PreparedCall {
    fn drop(&mut self) {
        if let Some(row) = &self.file {
            row.abandon_unsent();
            self.exchange.wake.notify_one();
        }
    }
}

impl CallWaiter {
    /// Ordinary wait: byte-identical `ServiceError` results; only the private details are dropped.
    pub(crate) async fn wait(self) -> Result<Value, ServiceError> {
        self.wait_detailed().await.map_err(|failure| failure.error)
    }

    /// Same single deadline, ticket/file owner and timeout behavior as `wait`, carrying the private
    /// bounded lease-conflict context beside the unchanged canonical error. All non-host failures
    /// (timeout, unavailable, disconnect) carry `None`.
    pub(crate) async fn wait_detailed(mut self) -> Result<Value, CallFailure> {
        let until = tokio::time::Instant::from_std(self.until);
        let result = tokio::time::timeout_at(until, async {
            match &mut self.reply {
                Reply::Inline(ticket) => ticket.settle().await.into_call_result(),
                Reply::File(receiver) => receiver
                    .await
                    .map_err(|_| CallFailure::from(errors::unavailable()))?,
            }
        })
        .await;
        match result {
            Ok(result) => result,
            Err(_) => {
                self.connection.fail(errors::timeout());
                Err(errors::timeout().into())
            }
        }
    }
}

use super::super::conflict::{CallFailure, LeaseConflict};
use super::super::pending::Reply;
use super::*;

/// Duplicate cleanup keeps this correlation owner after its UI deadline/cancel.
/// Ordinary calls stop their process on timeout before accepting later work.
pub(crate) struct RequestTicket {
    connection: Arc<Connection>,
    id: Option<u64>,
    confirmed: bool,
    receipt: Option<Arc<crate::studio::mcp::work::Receipt>>,
    reply: tokio::sync::oneshot::Receiver<Reply>,
}

pub(crate) struct Settlement {
    pub(crate) result: Result<Value, ServiceError>,
    pub(crate) confirmed: bool,
    /// Private bounded host lease-conflict context; `None` for every ordinary, disconnected or
    /// non-validating result. The Console-visible `result` is byte-identical with or without it.
    pub(crate) conflict: Option<LeaseConflict>,
}

impl Settlement {
    /// Moves the private context beside the unchanged canonical error (file-exchange and MCP paths).
    pub(crate) fn into_call_result(self) -> Result<Value, CallFailure> {
        match self.result {
            Ok(value) => Ok(value),
            Err(error) => Err(CallFailure {
                error,
                conflict: self.conflict.map(Box::new),
            }),
        }
    }
}

impl Connection {
    pub(crate) fn request(
        self: &Arc<Self>,
        id: u64,
        operation: &str,
        args: Value,
        duration: Duration,
    ) -> Result<RequestTicket, ServiceError> {
        let reply = self.pending.register(id, &self.alive)?;
        let mut ticket = RequestTicket {
            connection: self.clone(),
            id: Some(id),
            confirmed: false,
            receipt: crate::studio::mcp::work::current(),
            reply,
        };
        let frame = json!({"t":"req","id":id,"op":operation,"args":args,
            "deadlineMs":duration.as_millis().min(30_000) as u64});
        if self.send(frame, false)? == WriteAcceptance::Rejected {
            ticket.confirmed = true; // The host never accepted this operation.
            return Err(errors::busy());
        }
        Ok(ticket)
    }

    pub(crate) async fn call(
        self: &Arc<Self>,
        id: u64,
        operation: &str,
        args: Value,
        duration: Duration,
    ) -> Result<Value, ServiceError> {
        let until = tokio::time::Instant::now() + duration;
        let mut ticket = self.request(id, operation, args, duration)?;
        match tokio::time::timeout_at(until, ticket.settle()).await {
            Ok(settled) => settled.result,
            Err(_) => {
                self.fail(errors::timeout());
                Err(errors::timeout())
            }
        }
    }
}

impl RequestTicket {
    pub(crate) fn try_settle(&mut self) -> Option<Settlement> {
        self.id?;
        let reply = match self.reply.try_recv() {
            Ok(reply) => Some(reply),
            Err(tokio::sync::oneshot::error::TryRecvError::Empty) => return None,
            Err(tokio::sync::oneshot::error::TryRecvError::Closed) => None,
        };
        self.id = None;
        let settled = match reply {
            Some(Reply::Response(result)) => Settlement {
                result,
                confirmed: true,
                conflict: None,
            },
            Some(Reply::Conflict(error, conflict)) => Settlement {
                result: Err(error),
                confirmed: true,
                conflict: Some(conflict),
            },
            Some(Reply::Disconnected(error)) => Settlement {
                result: Err(error),
                confirmed: false,
                conflict: None,
            },
            None => Settlement {
                result: Err(errors::unavailable()),
                confirmed: false,
                conflict: None,
            },
        };
        self.confirmed = settled.confirmed;
        Some(settled)
    }

    pub(crate) async fn settle(&mut self) -> Settlement {
        let reply = (&mut self.reply).await;
        self.id = None;
        let settled = match reply {
            Ok(Reply::Response(result)) => Settlement {
                result,
                confirmed: true,
                conflict: None,
            },
            Ok(Reply::Conflict(error, conflict)) => Settlement {
                result: Err(error),
                confirmed: true,
                conflict: Some(conflict),
            },
            Ok(Reply::Disconnected(error)) => Settlement {
                result: Err(error),
                confirmed: false,
                conflict: None,
            },
            Err(_) => Settlement {
                result: Err(errors::unavailable()),
                confirmed: false,
                conflict: None,
            },
        };
        self.confirmed = settled.confirmed;
        settled
    }

    pub(crate) async fn wait_for_exit(&self, duration: Duration) -> bool {
        self.connection.wait_for_exit(duration).await
    }
}

impl Drop for RequestTicket {
    fn drop(&mut self) {
        if !self.confirmed {
            if let Some(receipt) = self.receipt.take() {
                crate::studio::mcp::work::await_host_exit(receipt, self.connection.clone());
            }
        }
        if let Some(id) = self.id.take() {
            self.connection.pending.abandon(id);
        }
    }
}

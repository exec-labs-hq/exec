//! Correlation or exact captured process exit proves settlement; elapsed time does not.
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde_json::Value;

use super::host::{errors, Connection, RequestTicket};

pub(super) async fn settle(
    mut ticket: RequestTicket,
    connection: &Arc<Connection>,
) -> Result<Value, ServiceError> {
    let result = ticket.settle().await;
    if result.confirmed {
        return result.result;
    }
    while !connection.has_exited() {
        connection.wait_for_exit(Duration::from_millis(100)).await;
    }
    Err(errors::unavailable())
}

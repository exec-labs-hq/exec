//! Daily classifier-call counts. A call is counted before its request is
//! emitted because an accepted inference call may incur a charge even if the
//! response is lost. Spending limits are enforced by the cloud gateway.

use rusqlite::Connection;

use exec_memory_protocol::errors::MemoryProtocolError;

use crate::db::queries_judgment;

pub fn record_call(conn: &Connection) -> Result<(), MemoryProtocolError> {
    queries_judgment::record_call(conn)
}

pub fn record_search_call(conn: &Connection) -> Result<(), MemoryProtocolError> {
    queries_judgment::record_search_call(conn)
}

pub fn record_cost(conn: &Connection, cost_usd: Option<&str>) -> Result<(), MemoryProtocolError> {
    queries_judgment::record_cost(conn, cost_usd)
}

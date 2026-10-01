//! Daily classifier-call reservation. Reservations happen before a request is
//! emitted because an accepted inference call may incur a charge even if the
//! response is lost.

use rusqlite::Connection;

use exec_memory_protocol::errors::MemoryProtocolError;

use super::thresholds::{CLASSIFIER_DAILY_CAP, SEARCH_DAILY_SUBCAP};
use crate::db::queries_judgment;

pub fn try_reserve(conn: &Connection) -> Result<bool, MemoryProtocolError> {
    queries_judgment::try_reserve_call(conn, CLASSIFIER_DAILY_CAP)
}

pub fn try_reserve_search(conn: &Connection) -> Result<bool, MemoryProtocolError> {
    queries_judgment::try_reserve_search_call(conn, CLASSIFIER_DAILY_CAP, SEARCH_DAILY_SUBCAP)
}

pub fn record_cost(conn: &Connection, cost_usd: Option<&str>) -> Result<(), MemoryProtocolError> {
    queries_judgment::record_cost(conn, cost_usd)
}

//! Cached classifier answers. Cache lookup stays inside memoryd so a hit never
//! crosses the daemon boundary or spends another inference call.

use chrono::{Duration, Utc};
use rusqlite::Connection;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{JudgeAnswers, JudgeRequest};

use crate::db::queries_judgment;

pub fn get(
    conn: &Connection,
    request: &JudgeRequest,
) -> Result<Option<JudgeAnswers>, MemoryProtocolError> {
    queries_judgment::cache_get(conn, &request.cache_key)
}

pub fn put(
    conn: &Connection,
    cache_key: &str,
    rubric_id: &str,
    rubric_hash: &str,
    resolved_model: &str,
    answer: &JudgeAnswers,
) -> Result<(), MemoryProtocolError> {
    queries_judgment::cache_put(
        conn,
        cache_key,
        rubric_id,
        rubric_hash,
        resolved_model,
        answer,
    )
}

pub fn prune_startup(conn: &Connection) -> Result<(), MemoryProtocolError> {
    let cutoff = (Utc::now() - Duration::days(30)).timestamp();
    queries_judgment::prune_cache(conn, cutoff, 1_000)
}

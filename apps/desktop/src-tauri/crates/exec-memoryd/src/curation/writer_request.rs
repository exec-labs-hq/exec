//! L4 writer request construction after the story pack and scope are fixed.

use exec_memory_protocol::{
    errors::MemoryProtocolError, MemorySettings, WriterCandidate, WriterRequest,
};
use rusqlite::Connection;
use serde_json::Value;

use super::writer_context;

pub(crate) fn build(
    conn: &Connection,
    job_id: String,
    story: Value,
    settings: &MemorySettings,
) -> Result<Option<WriterRequest>, MemoryProtocolError> {
    let route = settings
        .writer_route
        .candidates
        .iter()
        .map(|candidate| WriterCandidate {
            harness_id: candidate.harness_id.clone(),
            model_id: candidate.model_id.clone(),
            model_effort: candidate.model_effort.clone(),
        })
        .collect::<Vec<_>>();
    if route.is_empty() {
        return Ok(None);
    }
    Ok(Some(WriterRequest {
        job_id,
        similar: writer_context::similar_memories(conn, &story)?,
        story,
        route,
    }))
}

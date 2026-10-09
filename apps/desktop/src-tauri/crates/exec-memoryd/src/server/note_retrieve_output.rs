//! Public note metadata and requested content formatting.
use crate::search::searcher;
use exec_memory_protocol::*;

pub(super) fn item(
    memory: MemoryRecord,
    score: f64,
    detail: RetrievalDetail,
) -> Result<RetrievedNote, MemoryProtocolError> {
    let read = memory
        .read_ref
        .ok_or_else(|| MemoryProtocolError::Internal("Missing note read reference".into()))?;
    if read.read_token.is_empty() {
        return Err(MemoryProtocolError::Internal(
            "Unhydrated note read reference".into(),
        ));
    }
    let format_time = |at| {
        chrono::DateTime::<chrono::Utc>::from_timestamp(at, 0)
            .unwrap_or_default()
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string()
    };
    Ok(RetrievedNote {
        id: memory.id,
        scope: if memory.scope_kind == MemoryScopeKind::Project {
            RetrievalScope::Project
        } else {
            RetrievalScope::Personal
        },
        path: memory.path.unwrap_or_default(),
        read_token: read.read_token,
        content_hash: read.content_hash,
        title: memory.title,
        labels: memory.labels,
        applies_when: memory.applies_when,
        revision: memory.revision,
        created: format_time(memory.created_at),
        updated: format_time(memory.updated_at),
        status: memory.status,
        snippet: (detail == RetrievalDetail::Snippet)
            .then(|| searcher::truncate(&memory.body, 800)),
        lines: (detail == RetrievalDetail::Full)
            .then(|| memory.body.lines().map(str::to_string).collect()),
        score,
    })
}

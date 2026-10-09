//! Code-aware normalized documents built from current authoritative note digests.
use super::searcher::SearchOptions;
use exec_memory_protocol::{MemoryProtocolError, MemoryRecord};
use rusqlite::Connection;
use rust_stemmers::{Algorithm, Stemmer};
use std::collections::BTreeMap;

const MAX_INDEX_DOCUMENTS: usize = 4000;

pub struct Document {
    pub memory: MemoryRecord,
}
pub fn stems(text: &str) -> Vec<String> {
    let stemmer = Stemmer::create(Algorithm::English);
    text.split(|c: char| !c.is_alphanumeric() && c != '_' && c != '-')
        .flat_map(super::normalize::tokenize_query)
        .filter(|term| term.len() >= 2)
        .map(|term| stemmer.stem(&term).into_owned())
        .collect()
}
impl Document {
    pub fn new(memory: MemoryRecord) -> Self {
        Self { memory }
    }
    pub(super) fn fields(&self) -> [String; 5] {
        [
            self.memory.title.clone(),
            self.memory.labels.join(" "),
            self.memory.applies_when.clone().unwrap_or_default(),
            self.memory.refs.join(" "),
            self.memory.body.clone(),
        ]
        .map(|text| stems(&text).join(" "))
    }
    pub(super) fn fingerprint(&self) -> String {
        // Bump the format version when normalization changes. File bytes, not stat
        // metadata, drive refresh; unchanged notes need no document tokenization.
        let digest = self
            .memory
            .read_ref
            .as_ref()
            .map(|r| r.content_hash.clone())
            .unwrap_or_else(|| {
                crate::notes::content_hash(format!("{:?}", self.fields()).as_bytes())
            });
        crate::notes::content_hash(
            format!(
                "note-fts-v1:{:?}",
                (
                    &self.memory.id,
                    self.memory.scope_kind,
                    &self.memory.scope_id,
                    digest
                )
            )
            .as_bytes(),
        )
    }
}
pub fn documents(
    conn: &Connection,
    options: &SearchOptions<'_>,
) -> Result<Vec<Document>, MemoryProtocolError> {
    snapshot(conn, options).map(|(docs, _)| docs)
}
pub(crate) fn snapshot(
    conn: &Connection,
    options: &SearchOptions<'_>,
) -> Result<(Vec<Document>, usize), MemoryProtocolError> {
    let records = if options.project_id.is_none() && options.checkout.is_none() {
        if options.include_global {
            let store = crate::db::note_access::store(conn)?;
            let lane = store
                .personal_lane()
                .map_err(crate::db::note_access::note_error)?;
            crate::db::note_access::lane_records(conn, &store, &lane, None)?
        } else {
            Vec::new()
        }
    } else {
        crate::db::note_access::all_records(
            conn,
            options.project_id,
            options.checkout,
            options.include_global,
        )?
    };
    let count = records
        .iter()
        .filter(|memory| {
            memory.scope_kind == exec_memory_protocol::MemoryScopeKind::Project
                && memory.scope_id.as_deref() == options.project_id
        })
        .count();
    Ok((from_records(records, options), count))
}
pub(crate) fn from_records(
    records: Vec<MemoryRecord>,
    options: &SearchOptions<'_>,
) -> Vec<Document> {
    let mut lanes = BTreeMap::<String, Vec<MemoryRecord>>::new();
    for memory in records {
        let lane = memory
            .path
            .as_deref()
            .and_then(|p| std::path::Path::new(p).parent())
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        lanes.entry(lane).or_default().push(memory);
    }
    let mut selected = Vec::new();
    for memories in lanes.values_mut() {
        memories.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.path.cmp(&b.path)));
        // Rank eviction must not reduce the complete catalog used by dedupe/exact reads.
        for memory in memories.iter().take(2000) {
            if memory.status
                == options
                    .status
                    .unwrap_or(exec_memory_protocol::MemoryStatus::Active)
                && options
                    .labels
                    .iter()
                    .filter(|label| !label.trim().is_empty())
                    .all(|label| {
                        memory
                            .labels
                            .iter()
                            .any(|stored| stored.eq_ignore_ascii_case(label.trim()))
                    })
            {
                selected.push(memory.clone());
            }
        }
    }
    // Console can union many worktrees; bound normalization and serialized FTS work.
    // The complete catalog above remains available for exact reads and deduplication.
    selected.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.path.cmp(&b.path)));
    selected.truncate(MAX_INDEX_DOCUMENTS);
    selected.into_iter().map(Document::new).collect()
}

#[cfg(test)]
#[path = "lexical_tests.rs"]
mod tests;

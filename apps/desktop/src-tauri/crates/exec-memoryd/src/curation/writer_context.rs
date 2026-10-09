//! Scope-safe similar-memory cards for the bounded L4 writer context.

use exec_memory_protocol::{MemoryRecord, MemoryScopeKind, SimilarMemory};
use rusqlite::Connection;
use serde_json::Value;

use crate::search::normalize::tokenize_query;

const MAX_SIMILAR: usize = 10;
const MAX_CANDIDATES: usize = 100;
const MAX_TERMS: usize = 12;

pub(super) fn similar_memories(
    conn: &Connection,
    story: &Value,
) -> Result<Vec<SimilarMemory>, exec_memory_protocol::errors::MemoryProtocolError> {
    let scope = StoryScope::from_story(story)?;
    let terms = story_terms(story);
    if terms.is_empty() {
        return Ok(vec![]);
    }
    let mut records = crate::db::note_access::all_records(conn, scope.id.as_deref(), None, true)?;
    records.retain(|m| {
        m.scope_kind == scope.kind
            && m.scope_id == scope.id
            && matches!(
                m.status,
                exec_memory_protocol::MemoryStatus::Active
                    | exec_memory_protocol::MemoryStatus::Archived
            )
    });
    records.sort_by_key(|memory| std::cmp::Reverse(memory.updated_at));
    records.truncate(MAX_CANDIDATES);
    let mut memories = records
        .into_iter()
        .filter_map(|memory| {
            let score = relevance(&memory, &terms);
            (score > 0).then_some((score, memory))
        })
        .collect::<Vec<_>>();
    memories.sort_by(|(left_score, left), (right_score, right)| {
        right_score
            .cmp(left_score)
            .then_with(|| right.updated_at.cmp(&left.updated_at))
            .then_with(|| left.id.cmp(&right.id))
    });
    memories.truncate(MAX_SIMILAR);
    for (_, memory) in &mut memories {
        crate::db::note_access::hydrate_record(conn, memory)?;
    }
    Ok(memories
        .into_iter()
        .take(MAX_SIMILAR)
        .map(|(_, memory)| SimilarMemory {
            id: memory.id,
            title: memory.title,
            first_lines: memory.body.lines().take(2).map(str::to_string).collect(),
            labels: memory.labels,
            status: memory.status,
            archived_at: memory.archived_at,
            path: memory.path,
            read_ref: memory.read_ref,
        })
        .collect())
}

struct StoryScope {
    kind: MemoryScopeKind,
    id: Option<String>,
}

impl StoryScope {
    fn from_story(
        story: &Value,
    ) -> Result<Self, exec_memory_protocol::errors::MemoryProtocolError> {
        let kind = story
            .get("scope_kind")
            .and_then(Value::as_str)
            .ok_or_else(|| invalid("Curation story is missing its scope"))?;
        match kind {
            "project" => {
                let id = story
                    .get("scope_id")
                    .and_then(Value::as_str)
                    .filter(|id| !id.trim().is_empty())
                    .ok_or_else(|| invalid("Project curation story is missing its scope id"))?;
                Ok(Self {
                    kind: MemoryScopeKind::Project,
                    id: Some(id.to_string()),
                })
            }
            "user_global" => Ok(Self {
                kind: MemoryScopeKind::UserGlobal,
                id: None,
            }),
            _ => Err(invalid("Curation story has an invalid scope")),
        }
    }
}

fn story_terms(story: &Value) -> Vec<String> {
    let text = story
        .get("events")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|event| event.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join(" ");
    tokenize_query(&text)
        .into_iter()
        .filter(|term| term.len() >= 3)
        .take(MAX_TERMS)
        .collect()
}

fn relevance(memory: &MemoryRecord, terms: &[String]) -> u32 {
    let title = memory.title.to_lowercase();
    let body = memory.body.to_lowercase();
    let labels = memory.labels.join(" ").to_lowercase();
    let applies_when = memory
        .applies_when
        .as_deref()
        .unwrap_or_default()
        .to_lowercase();
    terms
        .iter()
        .map(|term| {
            if title.contains(term) {
                4
            } else if labels.contains(term) {
                3
            } else if applies_when.contains(term) {
                2
            } else {
                u32::from(body.contains(term))
            }
        })
        .sum()
}

fn invalid(message: &str) -> exec_memory_protocol::errors::MemoryProtocolError {
    exec_memory_protocol::errors::MemoryProtocolError::InvalidRequest(message.into())
}

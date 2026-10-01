//! Scope-safe similar-memory cards for the bounded L4 writer context.

use exec_memory_protocol::{MemoryRecord, MemoryScopeKind, SimilarMemory};
use rusqlite::{params, Connection};
use serde_json::Value;

use crate::db::queries_memory_state::{map_memory_row, MEMORY_SELECT};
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
    let sql = format!(
        "{MEMORY_SELECT} WHERE (m.scope_kind = ?1 OR (?1 = 'user_global' AND m.scope_kind = 'userglobal'))
         AND COALESCE(m.scope_id, '') = COALESCE(?2, '')
         AND m.status IN ('active', 'archived') ORDER BY m.updated_at DESC LIMIT {MAX_CANDIDATES}"
    );
    let mut statement = conn.prepare(&sql).map_err(internal)?;
    let mut memories = statement
        .query_map(params![scope.kind_name(), scope.id], map_memory_row)
        .map_err(internal)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(internal)?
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

    fn kind_name(&self) -> &'static str {
        match self.kind {
            MemoryScopeKind::Project => "project",
            MemoryScopeKind::UserGlobal => "user_global",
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

fn internal(error: impl ToString) -> exec_memory_protocol::errors::MemoryProtocolError {
    exec_memory_protocol::errors::MemoryProtocolError::Internal(error.to_string())
}

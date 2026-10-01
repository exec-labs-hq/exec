//! Console memory-list query with scoped filters and stable keyset pagination.

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::responses::{MemoryListCounts, MemoryPage};
use exec_memory_protocol::MemoryStatus;
use rusqlite::types::Value;
use rusqlite::{params_from_iter, Connection};

use super::queries_memory_state::{map_memory_row, status_str, MEMORY_SELECT};

const MAX_LIST_LIMIT: usize = 100;
const MAX_QUERY_BYTES: usize = 2_000;

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

fn scope_clause(project_id: Option<&str>, params: &mut Vec<Value>) -> Option<&'static str> {
    let canonical = project_id.and_then(crate::scope::resolve_memory_scope);
    let target = canonical.as_deref().or(project_id)?;
    for _ in 0..3 {
        params.push(Value::Text(target.to_string()));
    }
    Some(
        "(m.scope_kind IN ('user_global', 'userglobal') OR (m.scope_kind = 'project' AND (m.scope_id = ? OR m.scope_id IN (SELECT legacy_scope_id FROM memory_scope_aliases WHERE canonical_scope_id = ?) OR m.scope_id IN (SELECT canonical_scope_id FROM memory_scope_aliases WHERE legacy_scope_id = ?))))",
    )
}

fn parse_cursor(cursor: Option<&str>) -> Result<Option<(i64, String)>, MemoryProtocolError> {
    let Some(cursor) = cursor else {
        return Ok(None);
    };
    let Some((updated_at, id)) = cursor.rsplit_once(':') else {
        return Err(MemoryProtocolError::InvalidRequest(
            "Invalid memory-list cursor".into(),
        ));
    };
    let updated_at = updated_at
        .parse::<i64>()
        .map_err(|_| MemoryProtocolError::InvalidRequest("Invalid memory-list cursor".into()))?;
    if id.is_empty() {
        return Err(MemoryProtocolError::InvalidRequest(
            "Invalid memory-list cursor".into(),
        ));
    }
    Ok(Some((updated_at, id.to_string())))
}

fn literal_search_pattern(query: &str) -> String {
    let mut pattern = String::with_capacity(query.len() + 2);
    pattern.push('%');
    for character in query.chars() {
        if matches!(character, '%' | '_' | '\\') {
            pattern.push('\\');
        }
        pattern.push(character);
    }
    pattern.push('%');
    pattern
}

fn list_counts(
    conn: &Connection,
    project_id: Option<&str>,
) -> Result<MemoryListCounts, MemoryProtocolError> {
    let mut params = Vec::new();
    let where_clause = scope_clause(project_id, &mut params)
        .map(|scope| format!(" WHERE {scope}"))
        .unwrap_or_default();
    let sql = format!(
        "SELECT \
            COALESCE(SUM(CASE WHEN m.status = 'active' THEN 1 ELSE 0 END), 0), \
            COALESCE(SUM(CASE WHEN m.status = 'archived' THEN 1 ELSE 0 END), 0), \
            COUNT(*) \
         FROM memories m{where_clause}"
    );
    conn.query_row(&sql, params_from_iter(params), |row| {
        let active = row.get::<_, i64>(0)?;
        let archived = row.get::<_, i64>(1)?;
        let all = row.get::<_, i64>(2)?;
        Ok(MemoryListCounts {
            active: active as usize,
            archived: archived as usize,
            all: all as usize,
        })
    })
    .map_err(internal)
}

/// Lists active, archived, or all records visible to the selected project.
pub fn list_memories(
    conn: &Connection,
    status: Option<MemoryStatus>,
    query: Option<&str>,
    project_id: Option<&str>,
    limit: usize,
    cursor: Option<&str>,
) -> Result<MemoryPage, MemoryProtocolError> {
    let query = query.map(str::trim).filter(|query| !query.is_empty());
    if query.is_some_and(|query| query.len() > MAX_QUERY_BYTES) {
        return Err(MemoryProtocolError::InvalidRequest(
            "Memory-list query is too long".into(),
        ));
    }

    let counts = list_counts(conn, project_id)?;
    let cursor = parse_cursor(cursor)?;
    let mut params = Vec::new();
    let mut filters = Vec::new();
    if let Some(scope) = scope_clause(project_id, &mut params) {
        filters.push(scope.to_string());
    }
    if let Some(status) = status {
        filters.push("m.status = ?".to_string());
        params.push(Value::Text(status_str(status).to_string()));
    }
    if let Some(query) = query {
        filters.push(r"(m.title LIKE ? ESCAPE '\' COLLATE NOCASE OR m.body LIKE ? ESCAPE '\' COLLATE NOCASE OR m.labels LIKE ? ESCAPE '\' COLLATE NOCASE)".to_string());
        let pattern = literal_search_pattern(query);
        for _ in 0..3 {
            params.push(Value::Text(pattern.clone()));
        }
    }
    if let Some((updated_at, id)) = cursor {
        filters.push("(m.updated_at < ? OR (m.updated_at = ? AND m.id < ?))".to_string());
        params.push(Value::Integer(updated_at));
        params.push(Value::Integer(updated_at));
        params.push(Value::Text(id));
    }

    let bounded_limit = limit.clamp(1, MAX_LIST_LIMIT);
    params.push(Value::Integer((bounded_limit + 1) as i64));
    let sql = format!(
        "{MEMORY_SELECT}{} ORDER BY m.updated_at DESC, m.id DESC LIMIT ?",
        if filters.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", filters.join(" AND "))
        }
    );
    let mut statement = conn.prepare(&sql).map_err(internal)?;
    let mut memories = statement
        .query_map(params_from_iter(params), map_memory_row)
        .map_err(internal)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(internal)?;
    let next_cursor = if memories.len() > bounded_limit {
        memories.truncate(bounded_limit);
        memories
            .last()
            .map(|memory| format!("{}:{}", memory.updated_at, memory.id))
    } else {
        None
    };

    Ok(MemoryPage {
        memories,
        counts,
        next_cursor,
    })
}

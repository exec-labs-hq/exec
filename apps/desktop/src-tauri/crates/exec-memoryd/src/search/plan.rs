//! Query planning for precision-first FTS search.

use exec_memory_protocol::{errors::MemoryProtocolError, MemoryStatus};
use rusqlite::{params_from_iter, types::Value, Connection};

use super::normalize::tokenize_query;
use super::query::{build_fts5_query, QueryMode};

const COMMON_TERM_PERCENT: usize = 30;
const MIN_DOCUMENTS_FOR_COMMON_TERMS: usize = 10;
const MAX_TERMS: usize = 6;

const STOP_WORDS: &[&str] = &[
    "a", "about", "after", "all", "also", "an", "and", "any", "are", "as", "at", "be", "before",
    "by", "can", "do", "for", "from", "get", "has", "have", "how", "if", "in", "into", "is", "it",
    "its", "just", "of", "on", "or", "our", "should", "so", "that", "the", "their", "then",
    "there", "these", "this", "to", "use", "using", "was", "we", "when", "with", "you", "your",
];

#[derive(Debug, Clone)]
pub struct QueryAttempt {
    pub terms: Vec<String>,
    pub mode: QueryMode,
}

#[derive(Debug, Clone)]
pub struct SearchPlan {
    pub terms: Vec<String>,
    pub primary: QueryAttempt,
    pub relaxed: Option<QueryAttempt>,
    pub fallback: Option<QueryAttempt>,
    pub broad: bool,
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

/// Add scope values in the same order as the predicate's three project placeholders.
pub fn scope_clause(
    alias: &str,
    project_id: Option<&str>,
    include_global: bool,
    values: &mut Vec<Value>,
) -> Option<String> {
    let global = format!("{alias}scope_kind IN ('user_global', 'userglobal')");
    let project = project_id.map(|project_id| {
        for _ in 0..3 {
            values.push(Value::Text(project_id.to_string()));
        }
        format!(
            "({a}scope_kind = 'project' AND ({a}scope_id = ? OR {a}scope_id IN \
             (SELECT legacy_scope_id FROM memory_scope_aliases WHERE canonical_scope_id = ?) OR \
             {a}scope_id IN (SELECT canonical_scope_id FROM memory_scope_aliases WHERE legacy_scope_id = ?)))",
            a = alias
        )
    });
    match (project, include_global) {
        (Some(project), true) => Some(format!("({project} OR {global})")),
        (Some(project), false) => Some(project),
        (None, true) => Some(global),
        (None, false) => None,
    }
}

pub fn build_plan(
    conn: &Connection,
    raw: &str,
    from_task: bool,
    project_id: Option<&str>,
    include_global: bool,
    status: MemoryStatus,
) -> Result<Option<SearchPlan>, MemoryProtocolError> {
    let mut terms = tokenize_query(raw)
        .into_iter()
        .filter(|term| term.len() >= 2 && !STOP_WORDS.contains(&term.as_str()))
        .take(MAX_TERMS)
        .collect::<Vec<_>>();
    if terms.is_empty() {
        return Ok(None);
    }

    let documents = matching_documents(conn, None, project_id, include_global, status)?;
    let mut frequencies = terms
        .iter()
        .map(|term| {
            matching_documents(conn, Some(term), project_id, include_global, status)
                .map(|frequency| (term.clone(), frequency))
        })
        .collect::<Result<Vec<_>, _>>()?;
    if from_task {
        frequencies.sort_by_key(|(_, frequency)| *frequency);
        terms = frequencies.iter().map(|(term, _)| term.clone()).collect();
    }

    let is_common = |term: &str| {
        documents >= MIN_DOCUMENTS_FOR_COMMON_TERMS
            && frequencies
                .iter()
                .find(|(candidate, _)| candidate == term)
                .is_some_and(|(_, frequency)| frequency * 100 >= documents * COMMON_TERM_PERCENT)
    };
    let mut distinctive = terms
        .iter()
        .filter(|term| !is_common(term))
        .cloned()
        .collect::<Vec<_>>();
    let broad = distinctive.is_empty();
    let primary = if broad {
        QueryAttempt {
            terms: terms.clone(),
            mode: QueryMode::Or,
        }
    } else {
        distinctive.sort_by_key(|term| {
            frequencies
                .iter()
                .find(|(candidate, _)| candidate == term)
                .map(|(_, frequency)| *frequency)
                .unwrap_or(usize::MAX)
        });
        QueryAttempt {
            terms: distinctive.clone(),
            mode: QueryMode::And,
        }
    };
    let relaxed = if distinctive.len() > 2 {
        distinctive.sort_by_key(|term| {
            frequencies
                .iter()
                .find(|(candidate, _)| candidate == term)
                .map(|(_, frequency)| *frequency)
                .unwrap_or(0)
        });
        distinctive.pop();
        Some(QueryAttempt {
            terms: distinctive,
            mode: QueryMode::And,
        })
    } else {
        None
    };
    Ok(Some(SearchPlan {
        terms: terms.clone(),
        primary,
        relaxed,
        fallback: Some(QueryAttempt {
            terms,
            mode: QueryMode::Or,
        }),
        broad,
    }))
}

fn matching_documents(
    conn: &Connection,
    term: Option<&str>,
    project_id: Option<&str>,
    include_global: bool,
    status: MemoryStatus,
) -> Result<usize, MemoryProtocolError> {
    let mut values = Vec::new();
    let Some(scope) = scope_clause("m.", project_id, include_global, &mut values) else {
        return Ok(0);
    };
    let mut all_values = Vec::new();
    let matcher = term.and_then(|term| build_fts5_query(&[term.to_string()], QueryMode::And));
    if let Some(matcher) = matcher {
        all_values.push(Value::Text(matcher));
    }
    all_values.push(Value::Text(status_name(status).to_string()));
    all_values.extend(values);
    let match_clause = if term.is_some() {
        "memory_fts MATCH ? AND "
    } else {
        ""
    };
    let sql = if term.is_some() {
        format!(
            "SELECT COUNT(*) FROM memory_fts JOIN memories m ON m.id = memory_fts.memory_id \
             WHERE {match_clause}m.status = ? AND {scope}"
        )
    } else {
        format!("SELECT COUNT(*) FROM memories m WHERE m.status = ? AND {scope}")
    };
    conn.query_row(&sql, params_from_iter(all_values), |row| {
        row.get::<_, i64>(0)
    })
    .map(|count| count as usize)
    .map_err(internal)
}

pub fn status_name(status: MemoryStatus) -> &'static str {
    match status {
        MemoryStatus::Active => "active",
        MemoryStatus::Archived => "archived",
        MemoryStatus::Superseded => "superseded",
    }
}

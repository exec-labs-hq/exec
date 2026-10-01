//! Memory search execution using a precision-first FTS plan and relative ranking.

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::responses::MemorySearchPage;
use exec_memory_protocol::types::{MemorySearchResultItem, MemoryStatus};
use rusqlite::{params_from_iter, types::Value, Connection};

use super::metadata::{empty_page, known_labels, selected_project};
use super::plan::{build_plan, scope_clause, status_name, QueryAttempt};
use super::query::build_fts5_query;
use super::rank::{calculate_score, relevance_floor, ScoringInput};
use super::recent::page as recent_page;
use super::snippets::extract_why_matched;
use crate::db::queries_memory::parse_scope;
use crate::db::queries_memory_state::split_labels;

const DEFAULT_LIMIT: usize = 5;
const MAX_RESULTS: usize = 20;
const MAX_CANDIDATES: usize = 200;
const MAX_QUERY_BYTES: usize = 2_000;

#[derive(Debug, Default)]
pub struct SearchOptions<'a> {
    pub query: &'a str,
    pub task: Option<&'a str>,
    pub project_id: Option<&'a str>,
    pub labels: &'a [String],
    pub status: Option<MemoryStatus>,
    pub include_global: bool,
    pub limit: Option<usize>,
}

struct Hit {
    id: String,
    scope_kind: exec_memory_protocol::MemoryScopeKind,
    scope_id: Option<String>,
    project_name: Option<String>,
    title: String,
    body: String,
    labels: Vec<String>,
    applies_when: Option<String>,
    refs: Vec<String>,
    helpful: u32,
    harmful: u32,
    updated_at: i64,
    bm25: f64,
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

fn map_hit(row: &rusqlite::Row) -> rusqlite::Result<Hit> {
    let scope: String = row.get(1)?;
    let labels: String = row.get(6)?;
    let refs: String = row.get(8)?;
    Ok(Hit {
        id: row.get(0)?,
        scope_kind: parse_scope(&scope),
        scope_id: row.get(2)?,
        project_name: row.get(3)?,
        title: row.get(4)?,
        body: row.get(5)?,
        labels: split_labels(&labels),
        applies_when: row.get(7)?,
        refs: serde_json::from_str(&refs).unwrap_or_default(),
        helpful: row.get(9)?,
        harmful: row.get(10)?,
        updated_at: row.get(11)?,
        bm25: row.get(12)?,
    })
}

const HIT_COLUMNS: &str = "m.id, m.scope_kind, m.scope_id,
    CASE WHEN m.scope_kind = 'project' THEN COALESCE(p.display_name, 'Unnamed project') END,
    m.title, m.body, m.labels, m.applies_when, m.refs_json,
    m.helpful_count, m.harmful_count, m.updated_at";

/// Compatibility helper for existing internal callers.
pub fn execute_search(
    conn: &Connection,
    query: &str,
    project_id: Option<&str>,
    include_global: bool,
    limit: usize,
) -> Result<Vec<MemorySearchResultItem>, MemoryProtocolError> {
    execute_search_v2(
        conn,
        &SearchOptions {
            query,
            project_id,
            include_global,
            limit: Some(limit),
            ..SearchOptions::default()
        },
    )
    .map(|page| page.results)
}

pub fn execute_search_v2(
    conn: &Connection,
    options: &SearchOptions<'_>,
) -> Result<MemorySearchPage, MemoryProtocolError> {
    let task = options.task.filter(|task| !task.trim().is_empty());
    let query = options.query.trim();
    if query.len() > MAX_QUERY_BYTES || task.is_some_and(|task| task.len() > MAX_QUERY_BYTES) {
        return Err(MemoryProtocolError::InvalidRequest(
            "Memory search text is too long".into(),
        ));
    }
    let raw = if query.is_empty() {
        task.unwrap_or_default()
    } else {
        query
    };
    let status = options.status.unwrap_or(MemoryStatus::Active);
    let limit = options.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_RESULTS);
    let plan = build_plan(
        conn,
        raw,
        query.is_empty() && task.is_some(),
        options.project_id,
        options.include_global,
        status,
    )?;
    let Some(plan) = plan else {
        return if raw.is_empty() {
            recent_page(
                conn,
                options.project_id,
                options.include_global,
                status,
                limit,
            )
        } else {
            empty_page(conn, options.project_id, options.include_global, status)
        };
    };

    let mut hits = execute_attempt(conn, &plan.primary, options, status)?;
    if hits.len() < 3 {
        if let Some(relaxed) = &plan.relaxed {
            hits = execute_attempt(conn, relaxed, options, status)?;
        }
    }
    if hits.is_empty() {
        if let Some(fallback) = &plan.fallback {
            hits = execute_attempt(conn, fallback, options, status)?;
        }
    }

    let total_matches = hits.len().min(MAX_CANDIDATES);
    let best_bm25 = hits.iter().map(|hit| hit.bm25.abs()).fold(0.0, f64::max);
    let mut results = hits
        .into_iter()
        .map(|hit| ranked_item(hit, &plan.terms, options.project_id, best_bm25))
        .collect::<Vec<_>>();
    results.sort_by(|left, right| right.score.total_cmp(&left.score));
    let floor = results
        .first()
        .map(|result| relevance_floor(result.score))
        .unwrap_or(1.0);
    results.retain(|result| result.score >= floor);
    results.truncate(limit);

    let refine_hint = (plan.broad || total_matches > limit).then(|| {
        format!(
            "{total_matches} memories match. Add a distinctive word such as a tool, a file, or an error string."
        )
    });
    Ok(MemorySearchPage {
        truncated: total_matches > results.len(),
        results,
        next_cursor: None,
        total_matches,
        refine_hint,
        known_labels: known_labels(conn, options.project_id, options.include_global, status)?,
        reranked: false,
        project: selected_project(conn, options.project_id)?,
    })
}

fn execute_attempt(
    conn: &Connection,
    attempt: &QueryAttempt,
    options: &SearchOptions<'_>,
    status: MemoryStatus,
) -> Result<Vec<Hit>, MemoryProtocolError> {
    let Some(expression) = build_fts5_query(&attempt.terms, attempt.mode) else {
        return Ok(Vec::new());
    };
    let mut values = vec![
        Value::Text(expression),
        Value::Text(status_name(status).to_string()),
    ];
    let Some(scope) = scope_clause(
        "m.",
        options.project_id,
        options.include_global,
        &mut values,
    ) else {
        return Ok(Vec::new());
    };
    let labels = options
        .labels
        .iter()
        .filter(|label| !label.trim().is_empty())
        .collect::<Vec<_>>();
    let label_filters = labels
        .iter()
        .map(|_| "(' ' || lower(m.labels) || ' ') LIKE '% ' || lower(?) || ' %'")
        .collect::<Vec<_>>();
    values.extend(
        labels
            .into_iter()
            .map(|label| Value::Text(label.trim().to_string())),
    );
    let sql = format!(
        "SELECT {HIT_COLUMNS}, bm25(memory_fts, 0.0, 5.0, 1.0, 3.0) AS bm25_score
         FROM memory_fts
         JOIN memories m ON m.id = memory_fts.memory_id
         LEFT JOIN memory_projects p ON p.project_id = m.scope_id
         WHERE memory_fts MATCH ? AND m.status = ? AND {scope}{}
         ORDER BY bm25_score ASC, m.id ASC
         LIMIT {MAX_CANDIDATES}",
        if label_filters.is_empty() {
            String::new()
        } else {
            format!(" AND {}", label_filters.join(" AND "))
        }
    );
    let mut statement = conn.prepare(&sql).map_err(internal)?;
    let hits = statement
        .query_map(params_from_iter(values), map_hit)
        .map_err(internal)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(internal)?;
    Ok(hits)
}

fn ranked_item(
    hit: Hit,
    query_terms: &[String],
    project_id: Option<&str>,
    best_bm25: f64,
) -> MemorySearchResultItem {
    let score = calculate_score(&ScoringInput {
        bm25: hit.bm25,
        best_bm25,
        scope_kind: hit.scope_kind,
        scope_id: hit.scope_id.as_deref(),
        target_project_id: project_id,
        query_tokens: query_terms,
        title: &hit.title,
        labels: &hit.labels,
        applies_when: hit.applies_when.as_deref(),
        refs: &hit.refs,
        helpful_count: hit.helpful,
        harmful_count: hit.harmful,
        updated_at: hit.updated_at,
    });
    let why_matched = extract_why_matched(
        query_terms,
        &hit.title,
        &hit.body,
        &hit.labels,
        hit.applies_when.as_deref(),
        &hit.refs,
    );
    MemorySearchResultItem {
        memory_id: hit.id,
        title: hit.title,
        body: truncate_utf8(&hit.body, 800),
        labels: hit.labels.clone(),
        applies_when: hit.applies_when.clone(),
        scope: hit.scope_kind,
        scope_id: hit.scope_id,
        project_name: hit.project_name,
        why_matched,
        updated_at: hit.updated_at,
        score,
    }
}

fn truncate_utf8(value: &str, max_bytes: usize) -> String {
    if value.len() <= max_bytes {
        return value.to_string();
    }
    let mut end = max_bytes;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &value[..end])
}

//! Agent-only search preparation. Console search remains the direct BM25 path.

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{MemoryScopeKind, MemorySearchResultItem, MemoryStatus, SearchStep};
use rusqlite::{params_from_iter, types::Value, Connection};

use super::plan::{build_plan, scope_clause, status_name};
use super::rerank::{self, RerankCandidate, RerankInput};
use super::searcher::{execute_search_v2, SearchOptions};
use crate::db::queries_memory_state::read_memory;
use crate::judge::gates::Gates;

const RERANK_CANDIDATES: usize = 16;
const SMALL_SCOPE_PROBE: usize = RERANK_CANDIDATES + 1;

pub(crate) fn prepare(
    conn: &Connection,
    options: &SearchOptions<'_>,
    judge_model: Option<&str>,
    gates: &Gates,
) -> Result<SearchStep, MemoryProtocolError> {
    let limit = options.limit.unwrap_or(5).clamp(1, 20);
    let query = effective_query(options);
    if query.is_empty() {
        return Ok(SearchStep::Done {
            page: execute_search_v2(conn, options)?,
        });
    }
    let broad = build_plan(
        conn,
        query,
        options.query.trim().is_empty() && options.task.is_some_and(|task| !task.trim().is_empty()),
        options.project_id,
        options.include_global,
        options.status.unwrap_or(MemoryStatus::Active),
    )?
    .map(|plan| plan.broad)
    .unwrap_or(true);
    let wide = SearchOptions {
        query: options.query,
        task: options.task,
        project_id: options.project_id,
        labels: options.labels,
        status: options.status,
        include_global: options.include_global,
        limit: Some(RERANK_CANDIDATES),
    };
    let mut page = execute_search_v2(conn, &wide)?;
    let project_name = page
        .project
        .as_ref()
        .map(|project| project.display_name.as_str());
    let scope_candidates = small_scope_candidates(conn, options, project_name)?;
    let scope_is_small = scope_candidates.len() <= RERANK_CANDIDATES;
    let zero_fts_matches = page.total_matches == 0;
    let candidates = if zero_fts_matches {
        if scope_is_small {
            scope_candidates
        } else {
            Vec::new()
        }
    } else {
        with_revisions(conn, page.results.clone())?
    };
    page.results.truncate(limit);
    page.truncated = page.total_matches > page.results.len();
    rerank::prepare(
        conn,
        RerankInput {
            page,
            query,
            task: options.task,
            candidates,
            broad,
            zero_fts_matches,
            scope_is_small,
            limit,
        },
        judge_model,
        gates,
    )
}

fn effective_query<'a>(options: &'a SearchOptions<'a>) -> &'a str {
    let query = options.query.trim();
    if query.is_empty() {
        options.task.unwrap_or_default().trim()
    } else {
        query
    }
}

fn small_scope_candidates(
    conn: &Connection,
    options: &SearchOptions<'_>,
    project_name: Option<&str>,
) -> Result<Vec<RerankCandidate>, MemoryProtocolError> {
    let status = options.status.unwrap_or(MemoryStatus::Active);
    let mut values = vec![Value::Text(status_name(status).to_string())];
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
    let filters = labels
        .iter()
        .map(|_| "(' ' || lower(m.labels) || ' ') LIKE '% ' || lower(?) || ' %'")
        .collect::<Vec<_>>();
    values.extend(
        labels
            .into_iter()
            .map(|label| Value::Text(label.trim().to_string())),
    );
    let sql = format!(
        "SELECT m.id FROM memories m WHERE m.status = ? AND {scope}{} \
         ORDER BY m.updated_at DESC, m.id DESC LIMIT {SMALL_SCOPE_PROBE}",
        if filters.is_empty() {
            String::new()
        } else {
            format!(" AND {}", filters.join(" AND "))
        }
    );
    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
    let ids = statement
        .query_map(params_from_iter(values), |row| row.get::<_, String>(0))
        .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
    ids.into_iter()
        .map(|id| {
            let memory = read_memory(conn, &id)?;
            Ok(RerankCandidate {
                revision: memory.revision,
                result: MemorySearchResultItem {
                    memory_id: memory.id,
                    title: memory.title,
                    body: truncate(&memory.body, 800),
                    labels: memory.labels,
                    applies_when: memory.applies_when,
                    scope: memory.scope_kind,
                    scope_id: memory.scope_id,
                    project_name: if memory.scope_kind == MemoryScopeKind::Project {
                        project_name.map(str::to_string)
                    } else {
                        None
                    },
                    why_matched: vec!["semantic fallback".into()],
                    updated_at: memory.updated_at,
                    score: 0.0,
                },
            })
        })
        .collect()
}

fn with_revisions(
    conn: &Connection,
    results: Vec<MemorySearchResultItem>,
) -> Result<Vec<RerankCandidate>, MemoryProtocolError> {
    results
        .into_iter()
        .map(|result| {
            let revision = read_memory(conn, &result.memory_id)?.revision;
            Ok(RerankCandidate { result, revision })
        })
        .collect()
}

fn truncate(value: &str, max_bytes: usize) -> String {
    if value.len() <= max_bytes {
        return value.to_string();
    }
    let mut end = max_bytes;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &value[..end])
}

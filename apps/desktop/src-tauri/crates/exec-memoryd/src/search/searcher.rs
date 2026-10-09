//! Precision-first FTS5 search over the current authorized note snapshot.
use super::{
    fts::Snapshot,
    lexical::{self, Document},
    plan::from_index,
    rank::{calculate_score, relevance_floor, ScoringInput},
    snippets::extract_why_matched,
};
use exec_memory_protocol::responses::MemorySearchPage;
use exec_memory_protocol::{
    CheckoutContext, MemoryProtocolError, MemoryRecord, MemorySearchResultItem, MemoryStatus,
};
use rusqlite::Connection;

const MAX_CANDIDATES: usize = 200;
#[derive(Debug, Default)]
pub struct SearchOptions<'a> {
    pub query: &'a str,
    pub task: Option<&'a str>,
    pub project_id: Option<&'a str>,
    pub labels: &'a [String],
    pub status: Option<MemoryStatus>,
    pub include_global: bool,
    pub limit: Option<usize>,
    pub checkout: Option<&'a CheckoutContext>,
}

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
            ..Default::default()
        },
    )
    .map(|page| page.results)
}

pub fn execute_search_v2(
    conn: &Connection,
    options: &SearchOptions<'_>,
) -> Result<MemorySearchPage, MemoryProtocolError> {
    let (docs, count) = lexical::snapshot(conn, options)?;
    let mut page = from_snapshot(conn, options, docs, 20)?;
    if let Some(project) = &mut page.project {
        project.memory_count = count;
    }
    Ok(page)
}

pub(crate) fn from_snapshot(
    conn: &Connection,
    options: &SearchOptions<'_>,
    docs: Vec<Document>,
    max_return: usize,
) -> Result<MemorySearchPage, MemoryProtocolError> {
    let mut page = rank_snapshot(conn, options, &docs, max_return)?;
    super::read_results::hydrate(conn, &mut page, &docs)?;
    Ok(page)
}

pub(crate) fn rank_snapshot(
    conn: &Connection,
    options: &SearchOptions<'_>,
    docs: &[Document],
    max_return: usize,
) -> Result<MemorySearchPage, MemoryProtocolError> {
    let task = options.task.filter(|t| !t.trim().is_empty());
    let query = options.query.trim();
    if query.len() > 2000 || task.is_some_and(|t| t.len() > 2000) || options.labels.len() > 4 {
        return Err(MemoryProtocolError::InvalidRequest(
            "Memory search filters exceed their limits".into(),
        ));
    }
    let raw = if query.is_empty() {
        task.unwrap_or_default()
    } else {
        query
    };
    let index = Snapshot::synchronize(conn, docs)?;
    let limit = options.limit.unwrap_or(5).clamp(1, max_return);
    let mut labels = docs
        .iter()
        .flat_map(|doc| doc.memory.labels.clone())
        .collect::<Vec<_>>();
    labels.sort();
    labels.dedup();
    labels.truncate(50);
    let mut page = MemorySearchPage {
        results: vec![],
        next_cursor: None,
        truncated: false,
        total_matches: 0,
        refine_hint: None,
        known_labels: labels,
        reranked: false,
        project: super::metadata::selected_project(conn, options.project_id)?,
    };
    let Some(plan) = from_index(raw, query.is_empty() && task.is_some(), &index)? else {
        if raw.is_empty() {
            let mut recent = docs.iter().collect::<Vec<_>>();
            recent.sort_by(|a, b| {
                b.memory
                    .updated_at
                    .cmp(&a.memory.updated_at)
                    .then(a.memory.id.cmp(&b.memory.id))
            });
            page.total_matches = recent.len();
            page.truncated = recent.len() > limit;
            page.results = recent
                .into_iter()
                .take(limit)
                .map(|doc| {
                    item(
                        doc.memory.clone(),
                        0.5,
                        vec!["recent".into()],
                        page.project.as_ref().map(|p| p.display_name.as_str()),
                    )
                })
                .collect();
        }
        index.commit()?;
        return Ok(page);
    };
    let candidate_limit = MAX_CANDIDATES.max(max_return);
    let mut hits = index.search(&plan.primary, candidate_limit)?;
    if hits.len() < 3 {
        if let Some(relaxed) = &plan.relaxed {
            hits = index.search(relaxed, candidate_limit)?;
        }
    }
    if hits.is_empty() {
        if let Some(fallback) = &plan.fallback {
            hits = index.search(fallback, candidate_limit)?;
        }
    }
    hits.sort_by(|a, b| {
        b.1.total_cmp(&a.1)
            .then(docs[a.0].memory.id.cmp(&docs[b.0].memory.id))
    });
    hits.truncate(MAX_CANDIDATES.max(max_return));
    let best = hits.iter().map(|h| h.1).fold(0.0, f64::max);
    page.total_matches = hits.len();
    page.results = hits
        .into_iter()
        .map(|(index, bm25)| {
            let memory = &docs[index].memory;
            let score = calculate_score(&ScoringInput {
                bm25,
                best_bm25: best,
                scope_kind: memory.scope_kind,
                scope_id: memory.scope_id.as_deref(),
                target_project_id: options.project_id,
                query_tokens: &plan.terms,
                title: &memory.title,
                labels: &memory.labels,
                applies_when: memory.applies_when.as_deref(),
                refs: &memory.refs,
                helpful_count: memory.helpful_count,
                harmful_count: memory.harmful_count,
                updated_at: memory.updated_at,
            });
            let why = extract_why_matched(
                &plan.terms,
                &memory.title,
                &memory.body,
                &memory.labels,
                memory.applies_when.as_deref(),
                &memory.refs,
            );
            item(
                memory.clone(),
                score,
                why,
                page.project.as_ref().map(|p| p.display_name.as_str()),
            )
        })
        .collect();
    page.results.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then(a.memory_id.cmp(&b.memory_id))
    });
    let floor = page
        .results
        .first()
        .map(|r| relevance_floor(r.score))
        .unwrap_or(1.0);
    page.results.retain(|r| r.score >= floor);
    page.results.truncate(limit);
    page.truncated = page.total_matches > page.results.len();
    page.refine_hint = (plan.broad || page.total_matches > limit).then(|| {
        format!(
            "{} memories match. Add a distinctive word such as a tool, a file, or an error string.",
            page.total_matches
        )
    });
    index.commit()?;
    Ok(page)
}
pub(crate) fn item(
    memory: MemoryRecord,
    score: f64,
    why_matched: Vec<String>,
    project_name: Option<&str>,
) -> MemorySearchResultItem {
    MemorySearchResultItem {
        memory_id: memory.id,
        title: memory.title,
        body: truncate(&memory.body, 800),
        labels: memory.labels,
        applies_when: memory.applies_when,
        scope: memory.scope_kind,
        scope_id: memory.scope_id,
        project_name: if memory.scope_kind == exec_memory_protocol::MemoryScopeKind::Project {
            project_name.map(str::to_string)
        } else {
            None
        },
        why_matched,
        updated_at: memory.updated_at,
        score,
        path: memory.path,
        read_ref: memory.read_ref,
    }
}
pub(crate) fn truncate(value: &str, max: usize) -> String {
    if value.len() <= max {
        return value.into();
    }
    let mut end = max;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}...", &value[..end])
}

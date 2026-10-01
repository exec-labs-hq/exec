//! Optional, classifier-backed reranking for ambiguous agent memory searches.

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::responses::MemorySearchPage;
use exec_memory_protocol::{
    JudgeAnswers, JudgeError, JudgeRequest, MemorySearchResultItem, MemoryStatus, SearchStep,
    SimilarMemory, StepState,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::fingerprint::sha256_hex;
use crate::ingest::redact::scrub_secrets;
use crate::judge::thresholds::{
    SEARCH_RELEVANT_MIN, SEARCH_RERANK_CLOSE_SPREAD, SEARCH_RERANK_MAX_CANDIDATES,
};
use crate::judge::{budget, cache, gates::Gates, rubrics};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct RerankCandidate {
    pub result: MemorySearchResultItem,
    pub revision: u32,
}

pub(crate) struct RerankInput<'a> {
    pub page: MemorySearchPage,
    pub query: &'a str,
    pub task: Option<&'a str>,
    pub candidates: Vec<RerankCandidate>,
    pub broad: bool,
    pub zero_fts_matches: bool,
    pub scope_is_small: bool,
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PendingRerank {
    page: MemorySearchPage,
    candidates: Vec<RerankCandidate>,
    limit: usize,
    cache_key: String,
    rubric_id: String,
    rubric_hash: String,
    resolved_model: String,
}

pub(crate) fn prepare(
    conn: &Connection,
    input: RerankInput<'_>,
    model: Option<&str>,
    gates: &Gates,
) -> Result<SearchStep, MemoryProtocolError> {
    if !should_rerank(
        input.broad,
        input.zero_fts_matches,
        input.scope_is_small,
        &input.candidates,
    ) || !gates.classifier_open()
    {
        return Ok(done(input.page));
    }
    let Some(model) = model.filter(|model| !model.trim().is_empty()) else {
        return Ok(done(input.page));
    };
    let candidates = input
        .candidates
        .into_iter()
        .take(SEARCH_RERANK_MAX_CANDIDATES)
        .collect::<Vec<_>>();
    let redacted_query = scrub_secrets(input.query.trim(), None, None).content;
    let redacted_task = input
        .task
        .map(|task| scrub_secrets(task.trim(), None, None).content)
        .filter(|task| !task.is_empty());
    let relevance_task = relevance_task(&redacted_query, redacted_task.as_deref());
    let cards = cards(&candidates);
    let mut request = rubrics::search_relevance(&relevance_task, &cards, model);
    request.cache_key = cache_key(
        &request,
        &redacted_query,
        redacted_task.as_deref(),
        &candidates,
    );
    let pending = PendingRerank {
        page: input.page,
        candidates,
        limit: input.limit,
        cache_key: request.cache_key.clone(),
        rubric_id: request.rubric_id.clone(),
        rubric_hash: request.rubric_hash.clone(),
        resolved_model: request.resolved_model.clone(),
    };
    if let Some(answer) = cache::get(conn, &request)? {
        let page = apply(pending.clone(), &answer).unwrap_or(pending.page);
        return Ok(done(page));
    }
    let Some(state) = into_state(&pending) else {
        return Ok(done(pending.page));
    };
    if !budget::try_reserve_search(conn)? {
        return Ok(done(pending.page));
    }
    Ok(SearchStep::NeedsRerank { state, request })
}

pub(crate) fn finish(
    conn: &Connection,
    state: StepState,
    result: Result<JudgeAnswers, JudgeError>,
    gates: &Gates,
) -> Result<SearchStep, MemoryProtocolError> {
    let pending = parse_state(state)?;
    let answers = match result {
        Ok(answers) => answers,
        Err(error) => {
            gates.record_failure(&error);
            return Ok(done(pending.page));
        }
    };
    let page = match apply(pending.clone(), &answers) {
        Ok(page) => page,
        Err(()) => return Ok(done(pending.page)),
    };
    cache::put(
        conn,
        &pending.cache_key,
        &pending.rubric_id,
        &pending.rubric_hash,
        &pending.resolved_model,
        &answers,
    )?;
    budget::record_cost(conn, answers.cost_usd.as_deref())?;
    gates.record_success();
    Ok(done(page))
}

pub(crate) fn should_rerank(
    broad: bool,
    zero_fts_matches: bool,
    scope_is_small: bool,
    candidates: &[RerankCandidate],
) -> bool {
    if candidates.len() <= 1 && !scope_is_small {
        return false;
    }
    if zero_fts_matches && !candidates.is_empty() {
        return true;
    }
    if clear_winner(candidates) {
        return false;
    }
    if candidates.is_empty() {
        return false;
    }
    broad
        || (candidates.len() >= 3
            && candidates[0].result.score - candidates[1].result.score < SEARCH_RERANK_CLOSE_SPREAD)
}

fn clear_winner(candidates: &[RerankCandidate]) -> bool {
    candidates.len() >= 2
        && candidates[0].result.score >= 0.7
        && candidates[0].result.score >= 2.0 * candidates[1].result.score
}

fn cards(candidates: &[RerankCandidate]) -> Vec<SimilarMemory> {
    candidates
        .iter()
        .map(|candidate| SimilarMemory {
            id: candidate.result.memory_id.clone(),
            title: candidate.result.title.clone(),
            first_lines: candidate
                .result
                .body
                .lines()
                .take(2)
                .map(str::to_string)
                .collect(),
            labels: candidate.result.labels.clone(),
            status: MemoryStatus::Active,
            archived_at: None,
        })
        .collect()
}

fn cache_key(
    request: &JudgeRequest,
    query: &str,
    task: Option<&str>,
    candidates: &[RerankCandidate],
) -> String {
    let revisions = candidates
        .iter()
        .map(|candidate| format!("{}:{}", candidate.result.memory_id, candidate.revision))
        .collect::<Vec<_>>()
        .join("|");
    let intent = format!(
        "query:{}:{query}|task:{}:{}",
        query.len(),
        task.unwrap_or_default().len(),
        task.unwrap_or_default()
    );
    sha256_hex(&[
        &request.rubric_hash,
        &request.resolved_model,
        &intent,
        &revisions,
    ])
}

fn relevance_task(query: &str, task: Option<&str>) -> String {
    match (query, task) {
        ("", Some(task)) => format!("Task: {task}"),
        (query, Some(task)) => format!("Search query: {query}\nTask: {task}"),
        (query, None) => format!("Search query: {query}"),
    }
}

fn into_state(pending: &PendingRerank) -> Option<StepState> {
    let state = StepState(serde_json::to_value(pending).ok()?);
    state.within_limit().then_some(state)
}

fn parse_state(state: StepState) -> Result<PendingRerank, MemoryProtocolError> {
    state
        .within_limit()
        .then(|| serde_json::from_value(state.0).ok())
        .flatten()
        .ok_or_else(|| {
            MemoryProtocolError::InvalidRequest("Invalid search continuation state".into())
        })
}

fn apply(pending: PendingRerank, answers: &JudgeAnswers) -> Result<MemorySearchPage, ()> {
    let mut scored = pending
        .candidates
        .iter()
        .enumerate()
        .map(|(index, candidate)| {
            let key = format!("m{}", index + 1);
            let probability = answers
                .answers
                .get(&key)
                .and_then(|answer| answer.noul)
                .filter(|value| value.is_finite() && (0.0..=1.0).contains(value))
                .ok_or(())?;
            Ok((probability, candidate.result.clone()))
        })
        .collect::<Result<Vec<_>, ()>>()?;
    scored.retain(|(probability, _)| *probability >= SEARCH_RELEVANT_MIN);
    scored.sort_by(|(left_probability, left), (right_probability, right)| {
        right_probability
            .total_cmp(left_probability)
            .then_with(|| right.score.total_cmp(&left.score))
            .then_with(|| left.memory_id.cmp(&right.memory_id))
    });
    let mut page = pending.page;
    page.truncated = scored.len() > pending.limit;
    page.total_matches = scored.len();
    page.results = scored
        .into_iter()
        .map(|(_, result)| result)
        .take(pending.limit)
        .collect();
    if !page.results.is_empty() {
        page.refine_hint = None;
    }
    page.reranked = true;
    Ok(page)
}

fn done(page: MemorySearchPage) -> SearchStep {
    SearchStep::Done { page }
}

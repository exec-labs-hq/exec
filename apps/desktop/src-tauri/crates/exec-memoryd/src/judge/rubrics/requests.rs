use std::collections::BTreeMap;

use exec_memory_protocol::{JudgeRequest, MemoryDraft, QuestionSpec, SimilarMemory};
use serde_json::{json, Value};

use super::super::thresholds::{EVENTS_PER_CALL, SEARCH_RERANK_MAX_CANDIDATES, SUSPECTS_MAX};
use super::definitions::{
    label_choice, labels, rubric_hash, DOMAIN_TEXT, EVENT_ROLES, EVENT_ROLE_LABELS, EVIDENCE_TEXT,
    FALSE_TEXT, INTAKE, LABEL_TEXT, MATCH_TEXT, OUTCOME_TEXT, RELATION, RELATION_TEXT,
    RELEVANCE_TEXT, ROLE_TEXT, SCOPE_TEXT, SEARCH_RELEVANCE, SENSITIVE_TEXT, TRIAGE, TRUE_TEXT,
};
use crate::fingerprint::{canonical_json, sha256_hex};

fn noul(instructions: &str) -> QuestionSpec {
    QuestionSpec::Noul {
        instructions: instructions.to_string(),
        criteria: Some((TRUE_TEXT.to_string(), FALSE_TEXT.to_string())),
    }
}

fn choice(instructions: &str, labels: BTreeMap<String, Option<String>>) -> QuestionSpec {
    QuestionSpec::Choice {
        instructions: instructions.to_string(),
        labels,
    }
}

fn card(memory: &SimilarMemory) -> Value {
    json!({
        "id": memory.id,
        "title": memory.title,
        "first_lines": memory.first_lines,
        "labels": memory.labels,
        "status": memory.status,
        "archived": memory.archived_at.is_some(),
    })
}

fn finish(
    rubric_id: &str,
    model: &str,
    state: Value,
    questions: Vec<(String, QuestionSpec)>,
) -> JudgeRequest {
    let rubric_hash = rubric_hash(rubric_id);
    let questions_json = serde_json::to_value(&questions).unwrap_or(Value::Null);
    let cache_key = sha256_hex(&[
        rubric_id,
        &rubric_hash,
        model,
        &canonical_json(&state),
        &canonical_json(&questions_json),
    ]);
    JudgeRequest {
        rubric_id: rubric_id.to_string(),
        rubric_hash,
        resolved_model: model.to_string(),
        cache_key,
        state,
        questions,
    }
}

fn draft_state(draft: &MemoryDraft) -> Value {
    json!({
        "title": draft.title,
        "lines": draft.lines,
        "labels": draft.labels,
        "applies_when": draft.applies_when,
    })
}

/// Sensitive, matching-memory, and label questions for a draft with suspects.
pub fn intake(
    draft: &MemoryDraft,
    suspects: &[SimilarMemory],
    known_labels: &[String],
    model: &str,
) -> Option<JudgeRequest> {
    if suspects.is_empty() {
        return None;
    }
    let suspects = &suspects[..suspects.len().min(SUSPECTS_MAX)];
    let mut match_labels = suspects
        .iter()
        .map(|suspect| (suspect.id.clone(), Some(suspect.title.clone())))
        .collect::<BTreeMap<_, _>>();
    match_labels.insert("none".to_string(), None);

    let mut questions = vec![
        ("sensitive".to_string(), noul(SENSITIVE_TEXT)),
        ("match".to_string(), choice(MATCH_TEXT, match_labels)),
    ];
    if let Some(label) = label_choice(LABEL_TEXT, known_labels, choice) {
        questions.push(("label".to_string(), label));
    }
    let state = json!({
        "draft": draft_state(draft),
        "suspects": suspects.iter().map(card).collect::<Vec<_>>(),
    });
    Some(finish(INTAKE, model, state, questions))
}

/// Same, add detail, replaces, or unrelated, against one existing memory.
pub fn relation(draft: &MemoryDraft, existing: &SimilarMemory, model: &str) -> JudgeRequest {
    let questions = vec![(
        "relation".to_string(),
        choice(
            RELATION_TEXT,
            labels(&["same", "adds_detail", "replaces", "unrelated"]),
        ),
    )];
    finish(
        RELATION,
        model,
        json!({ "draft": draft_state(draft), "existing": card(existing) }),
        questions,
    )
}

/// One yes/no question per candidate (`m1` through `m16`).
pub fn search_relevance(task: &str, cards: &[SimilarMemory], model: &str) -> JudgeRequest {
    let mut memories = serde_json::Map::new();
    let mut questions = Vec::new();
    for (index, memory) in cards.iter().take(SEARCH_RERANK_MAX_CANDIDATES).enumerate() {
        let key = format!("m{}", index + 1);
        memories.insert(key.clone(), card(memory));
        questions.push((key, noul(RELEVANCE_TEXT)));
    }
    finish(
        SEARCH_RELEVANCE,
        model,
        json!({ "task": task, "memories": Value::Object(memories) }),
        questions,
    )
}

/// Triage of one finished chat using the supplied redacted projection.
pub fn triage(state: Value, known_labels: &[String], model: &str) -> JudgeRequest {
    let mut questions = vec![
        (
            "outcome".to_string(),
            choice(
                OUTCOME_TEXT,
                labels(&["succeeded", "partial", "failed", "abandoned"]),
            ),
        ),
        (
            "reusable".to_string(),
            noul(super::definitions::REUSABLE_TEXT),
        ),
        ("evidence".to_string(), noul(EVIDENCE_TEXT)),
        ("sensitive".to_string(), noul(SENSITIVE_TEXT)),
        (
            "scope".to_string(),
            choice(SCOPE_TEXT, labels(&["project", "everywhere"])),
        ),
    ];
    if let Some(domain) = label_choice(DOMAIN_TEXT, known_labels, choice) {
        questions.push(("domain".to_string(), domain));
    }
    finish(TRIAGE, model, state, questions)
}

/// One role question per event, bounded by `EVENTS_PER_CALL`.
pub fn event_roles(context: Value, events: &[(String, String)], model: &str) -> JudgeRequest {
    let mut texts = serde_json::Map::new();
    let mut questions = Vec::new();
    for (id, text) in events.iter().take(EVENTS_PER_CALL) {
        let key = format!("e{id}");
        texts.insert(key.clone(), Value::String(text.clone()));
        questions.push((key, choice(ROLE_TEXT, labels(&EVENT_ROLE_LABELS))));
    }
    finish(
        EVENT_ROLES,
        model,
        json!({ "context": context, "events": Value::Object(texts) }),
        questions,
    )
}

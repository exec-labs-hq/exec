use std::collections::BTreeMap;

use serde_json::{json, Value};

use crate::fingerprint::{canonical_json, sha256_hex};

pub const INTAKE: &str = "intake";
pub const RELATION: &str = "relation";
pub const SEARCH_RELEVANCE: &str = "search_relevance";
pub const TRIAGE: &str = "triage";
pub const EVENT_ROLES: &str = "event_roles";

pub const EVENT_ROLE_LABELS: [&str; 7] = [
    "routine",
    "error",
    "retry",
    "user_correction",
    "fix",
    "verification",
    "dead_end",
];

pub(crate) const TRUE_TEXT: &str = "It satisfies this question.";
pub(crate) const FALSE_TEXT: &str = "It does not satisfy this question.";
pub(crate) const SENSITIVE_TEXT: &str =
    "Does the draft contain a secret, credential, private key, personal data, or a customer name?";
pub(crate) const MATCH_TEXT: &str = "Which existing memory states the same fact as the draft, even if worded differently? Pick none if no memory does.";
pub(crate) const LABEL_TEXT: &str =
    "Which existing label best describes the draft? Pick new if none fits.";
pub(crate) const RELATION_TEXT: &str = "Compared with the existing memory, does the draft say the same thing, add new detail, replace it because the existing one is now wrong, or is it unrelated?";
pub(crate) const RELEVANCE_TEXT: &str =
    "Would this memory help an agent doing the task described in the state?";
pub(crate) const OUTCOME_TEXT: &str = "Did the agent complete the user's task in this chat?";
pub(crate) const REUSABLE_TEXT: &str =
    "Does this chat contain a correction or fix that a future agent in this project should reuse?";
pub(crate) const EVIDENCE_TEXT: &str = "Is that lesson supported by concrete events in the chat?";
pub(crate) const SCOPE_TEXT: &str = "Does the lesson apply only to this project or to any project?";
pub(crate) const DOMAIN_TEXT: &str =
    "Which existing label best describes the topic of the lesson? Pick new if none fits.";
pub(crate) const ROLE_TEXT: &str = "What role does this event play in the story of the chat?";

/// One static question, used to compute the rubric hash.
pub struct StaticQuestion {
    pub key: &'static str,
    pub kind: &'static str,
    pub instructions: &'static str,
}

const fn q(key: &'static str, kind: &'static str, instructions: &'static str) -> StaticQuestion {
    StaticQuestion {
        key,
        kind,
        instructions,
    }
}

pub const INTAKE_STATIC: [StaticQuestion; 3] = [
    q("sensitive", "noul", SENSITIVE_TEXT),
    q("match", "choice", MATCH_TEXT),
    q("label", "choice", LABEL_TEXT),
];
pub const RELATION_STATIC: [StaticQuestion; 1] = [q("relation", "choice", RELATION_TEXT)];
pub const SEARCH_STATIC: [StaticQuestion; 1] = [q("m", "noul", RELEVANCE_TEXT)];
pub const TRIAGE_STATIC: [StaticQuestion; 6] = [
    q("outcome", "choice", OUTCOME_TEXT),
    q("reusable", "noul", REUSABLE_TEXT),
    q("evidence", "noul", EVIDENCE_TEXT),
    q("sensitive", "noul", SENSITIVE_TEXT),
    q("scope", "choice", SCOPE_TEXT),
    q("domain", "choice", DOMAIN_TEXT),
];
pub const ROLES_STATIC: [StaticQuestion; 1] = [q("e", "choice", ROLE_TEXT)];

/// Hash of a rubric's static text.
pub fn hash_static(rubric_id: &str, questions: &[StaticQuestion]) -> String {
    let entries: Vec<Value> = questions
        .iter()
        .map(|question| {
            json!({ "key": question.key, "kind": question.kind, "instructions": question.instructions })
        })
        .collect();
    sha256_hex(&[rubric_id, &canonical_json(&Value::Array(entries))])
}

pub fn rubric_hash(rubric_id: &str) -> String {
    match rubric_id {
        INTAKE => hash_static(INTAKE, &INTAKE_STATIC),
        RELATION => hash_static(RELATION, &RELATION_STATIC),
        SEARCH_RELEVANCE => hash_static(SEARCH_RELEVANCE, &SEARCH_STATIC),
        TRIAGE => hash_static(TRIAGE, &TRIAGE_STATIC),
        EVENT_ROLES => hash_static(EVENT_ROLES, &ROLES_STATIC),
        _ => String::new(),
    }
}

pub(crate) fn labels(items: &[&str]) -> BTreeMap<String, Option<String>> {
    items.iter().map(|item| (item.to_string(), None)).collect()
}

/// Existing labels plus `new`, or `None` when there are no existing labels.
pub(crate) fn label_choice(
    instructions: &str,
    known_labels: &[String],
    build: impl FnOnce(&str, BTreeMap<String, Option<String>>) -> exec_memory_protocol::QuestionSpec,
) -> Option<exec_memory_protocol::QuestionSpec> {
    if known_labels.is_empty() {
        return None;
    }
    let mut labels = known_labels
        .iter()
        .take(30)
        .map(|label| (label.clone(), None))
        .collect::<BTreeMap<_, _>>();
    labels.insert("new".to_string(), None);
    Some(build(instructions, labels))
}

//! Query planning for precision-first note search.

use super::{fts::Snapshot, lexical};
use exec_memory_protocol::MemoryProtocolError;
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueryMode {
    And,
    Or,
}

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

pub(super) fn from_index(
    raw: &str,
    from_task: bool,
    index: &Snapshot<'_>,
) -> Result<Option<SearchPlan>, MemoryProtocolError> {
    let mut terms = lexical::stems(raw)
        .into_iter()
        .filter(|term| term.len() >= 2 && !STOP_WORDS.contains(&term.as_str()))
        .take(MAX_TERMS)
        .collect::<Vec<_>>();
    if terms.is_empty() {
        return Ok(None);
    }

    terms.dedup();
    let documents = index.document_count();
    let mut frequencies = terms
        .iter()
        .map(|term| {
            index
                .frequency(term)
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

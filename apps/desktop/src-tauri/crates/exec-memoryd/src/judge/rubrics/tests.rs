use exec_memory_protocol::{MemoryDraft, MemoryScopeKind, MemoryStatus, RawDraft, SimilarMemory};
use serde_json::json;

use super::*;

fn draft() -> MemoryDraft {
    MemoryDraft::tidy(RawDraft {
        title: "Use pnpm".into(),
        lines: vec!["Use pnpm.".into()],
        labels: vec!["pnpm".into()],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::Project,
        scope_id: Some("proj_a".into()),
    })
    .unwrap()
}

fn suspect(id: &str) -> SimilarMemory {
    SimilarMemory {
        id: id.into(),
        title: format!("title {id}"),
        first_lines: vec!["line".into()],
        labels: vec!["pnpm".into()],
        status: MemoryStatus::Active,
        archived_at: None,
    }
}

#[test]
fn rubric_hash_changes_when_an_instruction_changes() {
    let first = StaticQuestion {
        key: "k",
        kind: "noul",
        instructions: "one",
    };
    let second = StaticQuestion {
        key: "k",
        kind: "noul",
        instructions: "two",
    };
    let a = hash_static("x", &[first]);
    let b = hash_static("x", &[second]);
    assert_ne!(a, b);
    assert_eq!(
        a,
        hash_static(
            "x",
            &[StaticQuestion {
                key: "k",
                kind: "noul",
                instructions: "one"
            }]
        )
    );
    for id in [INTAKE, RELATION, SEARCH_RELEVANCE, TRIAGE, EVENT_ROLES] {
        assert_eq!(rubric_hash(id).len(), 64);
    }
}

#[test]
fn intake_needs_suspects_and_bounds_its_labels() {
    assert!(intake(&draft(), &[], &[], "m").is_none());
    let many = (0..40)
        .map(|index| suspect(&format!("mem_{index}")))
        .collect::<Vec<_>>();
    let request = intake(&draft(), &many, &["pnpm".into()], "m").unwrap();
    let exec_memory_protocol::QuestionSpec::Choice { labels, .. } = &request.questions[1].1 else {
        panic!("match is a choice")
    };
    assert_eq!(labels.len(), super::super::thresholds::SUSPECTS_MAX + 1);
    assert!(labels.contains_key("none"));
    assert_eq!(request.questions.len(), 3);
    assert_eq!(
        intake(&draft(), &many[..2], &[], "m")
            .unwrap()
            .questions
            .len(),
        2
    );
}

#[test]
fn cache_key_tracks_model_state_and_rubric() {
    let suspects = [suspect("mem_1")];
    let first = intake(&draft(), &suspects, &[], "model-a").unwrap();
    let second = intake(&draft(), &suspects, &[], "model-b").unwrap();
    assert_ne!(first.cache_key, second.cache_key);
    assert_eq!(
        first.cache_key,
        intake(&draft(), &suspects, &[], "model-a")
            .unwrap()
            .cache_key
    );
    let mut changed = suspects.clone();
    changed[0].title = "changed".into();
    assert_ne!(
        first.cache_key,
        intake(&draft(), &changed, &[], "model-a")
            .unwrap()
            .cache_key
    );
}

#[test]
fn question_counts_stay_inside_the_gateway_limit() {
    let cards = (0..20)
        .map(|index| suspect(&format!("mem_{index}")))
        .collect::<Vec<_>>();
    assert_eq!(
        search_relevance("task", &cards, "m").questions.len(),
        super::super::thresholds::SEARCH_RERANK_MAX_CANDIDATES
    );
    let events = (0..30)
        .map(|index| (index.to_string(), "text".into()))
        .collect::<Vec<_>>();
    let request = event_roles(json!({}), &events, "m");
    assert_eq!(
        request.questions.len(),
        super::super::thresholds::EVENTS_PER_CALL
    );
    assert_eq!(request.questions[0].0, "e0");
    assert!(triage(json!({}), &[], "m").questions.len() <= 16);
    assert_eq!(
        relation(&draft(), &suspect("mem_1"), "m").questions.len(),
        1
    );
}

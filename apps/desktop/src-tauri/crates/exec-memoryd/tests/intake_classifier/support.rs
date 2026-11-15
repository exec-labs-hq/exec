use std::collections::BTreeMap;

use crate::support::memory_v2;
use exec_memory_protocol::{
    Actor, Answer, IntakeStep, JudgeAnswers, MemoryScopeKind, RawDraft, RememberOutcome, StepState,
    Via,
};
use exec_memoryd::intake::intake_prepare_with_gate;
use exec_memoryd::judge::gates::Gates;

pub fn draft(scope_id: &str, title: &str, line: &str) -> RawDraft {
    RawDraft {
        title: title.into(),
        lines: vec![line.into()],
        labels: vec!["workflow".into()],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::Project,
        scope_id: Some(scope_id.into()),
    }
}

pub fn answer(choice: Option<&str>, noul: Option<f64>, probabilities: &[(&str, f64)]) -> Answer {
    Answer {
        choice: choice.map(str::to_string),
        noul,
        score: None,
        confidence: probabilities.first().map(|(_, value)| *value),
        probabilities: probabilities
            .iter()
            .map(|(label, value)| ((*label).to_string(), *value))
            .collect(),
    }
}

pub fn answers(items: &[(&str, Answer)]) -> JudgeAnswers {
    JudgeAnswers {
        model: "provider:decide-v1".into(),
        answers: items
            .iter()
            .map(|(key, answer)| ((*key).to_string(), answer.clone()))
            .collect::<BTreeMap<_, _>>(),
        cost_usd: Some("0.0001".into()),
    }
}

pub fn needs_judge(step: IntakeStep) -> (StepState, exec_memory_protocol::JudgeRequest) {
    match step {
        IntakeStep::NeedsJudge { state, request } => (state, request),
        other => panic!("expected judge step, got {other:?}"),
    }
}

pub fn seed(conn: &mut rusqlite::Connection) -> String {
    let scope_id = memory_v2::project(conn, "proj_classifier").project_id;
    let result = intake_prepare_with_gate(
        conn,
        draft(&scope_id, "Use pnpm", "Use pnpm for package management."),
        &Actor::agent(Some("codex".into())),
        Via::Mcp,
        None,
        None,
        &Gates::default(),
    )
    .unwrap();
    match result {
        IntakeStep::Done {
            outcome: RememberOutcome::Created { memory },
        } => memory.id,
        other => panic!("expected seed memory, got {other:?}"),
    }
}

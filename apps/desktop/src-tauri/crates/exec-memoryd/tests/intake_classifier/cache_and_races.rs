use exec_memory_protocol::{Actor, IntakeStep, MemoryDraft, RememberOutcome, Via};
use exec_memoryd::db::queries_memory::insert_memory;
use exec_memoryd::db::queries_memory::{get_memory, update_memory};
use exec_memoryd::intake::{intake_continue_with_gate, intake_prepare_with_gate};
use exec_memoryd::judge::cache;
use exec_memoryd::judge::gates::Gates;

use crate::intake_classifier_support::{answer, answers, draft, needs_judge, seed};

#[test]
fn cached_answers_are_model_scoped_and_do_not_spend_another_call() {
    let mut conn = crate::memory_v2::migrated_database();
    let scope_id = crate::memory_v2::project(&conn, "proj_classifier").project_id;
    let gates = Gates::default();
    let actor = Actor::agent(Some("codex".into()));
    seed(&mut conn);
    let raw = draft(
        &scope_id,
        "Install policy",
        "Use pnpm install after changing dependencies.",
    );

    let (state, request) = needs_judge(
        intake_prepare_with_gate(
            &mut conn,
            raw.clone(),
            &actor,
            Via::Mcp,
            None,
            Some("provider:decide-v1"),
            &gates,
        )
        .unwrap(),
    );
    let cached = answers(&[
        ("sensitive", answer(None, Some(0.0), &[])),
        ("match", answer(Some("none"), None, &[("none", 0.95)])),
    ]);
    cache::put(
        &conn,
        &request.cache_key,
        &request.rubric_id,
        &request.rubric_hash,
        "provider:decide-v1",
        &cached,
    )
    .unwrap();

    let different_model = intake_prepare_with_gate(
        &mut conn,
        raw.clone(),
        &actor,
        Via::Mcp,
        None,
        Some("provider:decide-v2"),
        &gates,
    )
    .unwrap();
    assert!(matches!(different_model, IntakeStep::NeedsJudge { .. }));
    let cached_result = intake_prepare_with_gate(
        &mut conn,
        raw,
        &actor,
        Via::Mcp,
        None,
        Some("provider:decide-v1"),
        &gates,
    )
    .unwrap();
    assert!(matches!(
        cached_result,
        IntakeStep::Done {
            outcome: RememberOutcome::Created { .. }
        }
    ));
    let calls: i64 = conn
        .query_row("SELECT calls FROM judge_usage", [], |row| row.get(0))
        .unwrap();
    assert_eq!(calls, 2, "the cache hit must not reserve a third call");
    assert!(state.within_limit());
}

#[test]
fn matching_none_after_a_concurrent_write_confirms_the_new_exact_memory() {
    let mut conn = crate::memory_v2::migrated_database();
    let scope_id = crate::memory_v2::project(&conn, "proj_classifier").project_id;
    let gates = Gates::default();
    let actor = Actor::agent(Some("codex".into()));
    seed(&mut conn);
    let raw = draft(
        &scope_id,
        "Install policy",
        "Use pnpm install after changing dependencies.",
    );

    let (state, _) = needs_judge(
        intake_prepare_with_gate(
            &mut conn,
            raw.clone(),
            &actor,
            Via::Mcp,
            None,
            Some("provider:decide-v1"),
            &gates,
        )
        .unwrap(),
    );
    let concurrent = MemoryDraft::tidy(raw).unwrap();
    let existing = insert_memory(&mut conn, &concurrent, &actor, Via::Mcp, None).unwrap();
    let outcome = intake_continue_with_gate(
        &mut conn,
        state,
        Ok(answers(&[
            ("sensitive", answer(None, Some(0.0), &[])),
            ("match", answer(Some("none"), None, &[("none", 0.95)])),
        ])),
        &gates,
    )
    .unwrap();
    assert_eq!(
        outcome,
        IntakeStep::Done {
            outcome: RememberOutcome::Confirmed {
                memory_id: existing.id
            }
        }
    );
}

#[test]
fn relation_answer_requires_a_new_decision_when_its_target_changes() {
    let mut conn = crate::memory_v2::migrated_database();
    let scope_id = crate::memory_v2::project(&conn, "proj_classifier").project_id;
    let gates = Gates::default();
    let actor = Actor::agent(Some("codex".into()));
    let target_id = seed(&mut conn);

    let (state, _) = needs_judge(
        intake_prepare_with_gate(
            &mut conn,
            draft(
                &scope_id,
                "Tool choice",
                "Use pnpm instead of npm for dependencies.",
            ),
            &actor,
            Via::Mcp,
            None,
            Some("provider:decide-v1"),
            &gates,
        )
        .unwrap(),
    );
    let first_relation = intake_continue_with_gate(
        &mut conn,
        state,
        Ok(answers(&[
            ("sensitive", answer(None, Some(0.0), &[])),
            (
                "match",
                answer(
                    Some(&target_id),
                    None,
                    &[(target_id.as_str(), 0.9), ("none", 0.05)],
                ),
            ),
        ])),
        &gates,
    )
    .unwrap();
    let (relation_state, _) = needs_judge(first_relation);

    change_target(&mut conn, &target_id);
    let outcome = intake_continue_with_gate(
        &mut conn,
        relation_state,
        Ok(answers(&[(
            "relation",
            answer(Some("same"), None, &[("same", 0.9)]),
        )])),
        &gates,
    )
    .unwrap();
    let changed = get_memory(&conn, &target_id, Some(&scope_id)).unwrap();
    assert!(changed.body.contains("Independent human edit"));
    assert_eq!(changed.revision, 2);
    assert!(matches!(
        outcome,
        IntakeStep::Done {
            outcome: RememberOutcome::NeedsDecision { .. }
        }
    ));
}

fn change_target(conn: &mut rusqlite::Connection, id: &str) {
    let scope_id = crate::memory_v2::project(conn, "proj_classifier").project_id;
    let memory = get_memory(conn, id, Some(&scope_id)).unwrap();
    let mut lines: Vec<String> = memory.body.lines().map(str::to_string).collect();
    lines.push(format!("Independent human edit {}", uuid::Uuid::new_v4()));
    let draft = MemoryDraft::tidy(exec_memory_protocol::RawDraft {
        title: memory.title,
        lines,
        labels: memory.labels,
        applies_when: memory.applies_when,
        refs: memory.refs,
        scope_kind: memory.scope_kind,
        scope_id: memory.scope_id,
    })
    .unwrap();
    update_memory(conn, id, &draft, &Actor::user(), Via::Ui).unwrap();
}

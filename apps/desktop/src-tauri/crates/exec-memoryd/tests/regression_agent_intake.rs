//! Regression coverage for direct agent writes while the semantic judge is unavailable.

use exec_memory_protocol::{
    Actor, AgentDecision, DecisionAction, IntakeStep, MemoryScopeKind, RawDraft, RememberOutcome,
    Via,
};
use exec_memoryd::db::queries_memory_state::archive_memory;
use exec_memoryd::db::run_migrations;
use exec_memoryd::intake::{intake_prepare, FakeJudge};

fn draft(title: &str, lines: &[&str]) -> RawDraft {
    RawDraft {
        title: title.into(),
        lines: lines.iter().map(|line| (*line).into()).collect(),
        labels: vec!["workflow".into()],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::Project,
        scope_id: Some("proj_agent_intake".into()),
    }
}

#[test]
fn an_agent_decision_is_applied_and_sensitive_text_is_never_stored() {
    let mut conn = rusqlite::Connection::open_in_memory().unwrap();
    run_migrations(&mut conn).unwrap();
    let agent = Actor::agent(Some("codex".into()));
    let judge = FakeJudge::unavailable();

    let first = intake_prepare(
        &mut conn,
        draft("Use pnpm", &["Use pnpm for this repository."]),
        &agent,
        Via::Mcp,
        None,
        judge,
    )
    .unwrap();
    let target_id = match first {
        IntakeStep::Done {
            outcome: RememberOutcome::Created { memory },
        } => memory.id,
        other => panic!("expected setup creation, got {other:?}"),
    };

    let append = intake_prepare(
        &mut conn,
        draft(
            "Package commands",
            &["Use pnpm install after changing dependencies."],
        ),
        &agent,
        Via::Mcp,
        Some(AgentDecision {
            action: DecisionAction::Append,
            target_id: Some(target_id.clone()),
        }),
        judge,
    )
    .unwrap();
    assert!(matches!(
        append,
        IntakeStep::Done {
            outcome: RememberOutcome::Extended { .. }
        }
    ));

    let replacement = intake_prepare(
        &mut conn,
        draft("Use pnpm only", &["Do not use npm in this repository."]),
        &agent,
        Via::Mcp,
        Some(AgentDecision {
            action: DecisionAction::Replace,
            target_id: Some(target_id),
        }),
        judge,
    )
    .unwrap();
    assert!(matches!(
        replacement,
        IntakeStep::Done {
            outcome: RememberOutcome::Replaced { .. }
        }
    ));

    let secret = intake_prepare(
        &mut conn,
        draft(
            "Credential",
            &["Set token=verysecretvalue before deploying."],
        ),
        &agent,
        Via::Mcp,
        None,
        judge,
    )
    .unwrap();
    assert!(matches!(
        secret,
        IntakeStep::Done {
            outcome: RememberOutcome::Refused {
                reason: exec_memory_protocol::RefusedReason::Sensitive
            }
        }
    ));
    let secret_rows: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memories WHERE body LIKE '%verysecretvalue%'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(secret_rows, 0);
}

#[test]
fn direct_agent_writes_never_fall_back_to_candidates_without_a_judge() {
    let mut conn = rusqlite::Connection::open_in_memory().unwrap();
    run_migrations(&mut conn).unwrap();
    let agent = Actor::agent(Some("codex".into()));
    let judge = FakeJudge::unavailable();

    let created = intake_prepare(
        &mut conn,
        draft(
            "Run typecheck first",
            &["Run npm run typecheck before committing."],
        ),
        &agent,
        Via::Mcp,
        None,
        judge,
    )
    .unwrap();
    let memory_id = match created {
        IntakeStep::Done {
            outcome: RememberOutcome::Created { memory },
        } => {
            assert_eq!(memory.created_by, agent);
            memory.id
        }
        other => panic!("expected direct creation, got {other:?}"),
    };

    let candidate_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_candidates", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(candidate_count, 0);

    let confirmed = intake_prepare(
        &mut conn,
        draft(
            "Run typecheck first",
            &["Run npm run typecheck before committing."],
        ),
        &agent,
        Via::Mcp,
        None,
        judge,
    )
    .unwrap();
    assert_eq!(
        confirmed,
        IntakeStep::Done {
            outcome: RememberOutcome::Confirmed {
                memory_id: memory_id.clone()
            }
        }
    );

    archive_memory(&mut conn, &memory_id, &Actor::user(), Via::Ui).unwrap();
    let blocked = intake_prepare(
        &mut conn,
        draft(
            "Run typecheck first",
            &["Run npm run typecheck before committing."],
        ),
        &agent,
        Via::Mcp,
        None,
        judge,
    )
    .unwrap();
    assert!(matches!(
        blocked,
        IntakeStep::Done {
            outcome: RememberOutcome::BlockedArchived { .. }
        }
    ));

    let uncertain = intake_prepare(
        &mut conn,
        draft(
            "Check the build",
            &["Run the build command before committing."],
        ),
        &agent,
        Via::Mcp,
        None,
        judge,
    )
    .unwrap();
    assert!(matches!(
        uncertain,
        IntakeStep::Done {
            outcome: RememberOutcome::NeedsDecision { .. }
        }
    ));
}

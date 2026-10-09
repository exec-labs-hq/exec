//! Regression coverage for direct agent writes while the semantic judge is unavailable.

use exec_memory_protocol::{
    Actor, AgentDecision, DecisionAction, IntakeStep, MemoryScopeKind, RawDraft, RememberOutcome,
    Via,
};
use exec_memoryd::db::queries_memory_state::archive_memory;
#[path = "support/memory_v2.rs"]
mod memory_v2;
use exec_memoryd::intake::FakeJudge;

fn draft(scope_id: &str, title: &str, lines: &[&str]) -> RawDraft {
    RawDraft {
        title: title.into(),
        lines: lines.iter().map(|line| (*line).into()).collect(),
        labels: vec!["workflow".into()],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::Project,
        scope_id: Some(scope_id.into()),
    }
}

#[test]
fn an_agent_decision_is_applied_and_sensitive_text_is_never_stored() {
    let mut conn = memory_v2::migrated_database();
    let scope_id = memory_v2::project(&conn, "proj_agent_intake").project_id;
    let agent = Actor::agent(Some("codex".into()));
    let judge = FakeJudge::unavailable();

    let first = intake_prepare(
        &mut conn,
        draft(&scope_id, "Use pnpm", &["Use pnpm for this repository."]),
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
            &scope_id,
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
        draft(
            &scope_id,
            "Use pnpm only",
            &["Do not use npm in this repository."],
        ),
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
            &scope_id,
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
    let secret_rows = exec_memoryd::db::note_access::all_records(&conn, None, None, true)
        .unwrap()
        .into_iter()
        .filter(|memory| memory.body.contains("verysecretvalue"))
        .count();
    assert_eq!(secret_rows, 0);
}

#[test]
fn direct_agent_writes_never_fall_back_to_candidates_without_a_judge() {
    let mut conn = memory_v2::migrated_database();
    let scope_id = memory_v2::project(&conn, "proj_agent_intake").project_id;
    let agent = Actor::agent(Some("codex".into()));
    let judge = FakeJudge::unavailable();

    let created = intake_prepare(
        &mut conn,
        draft(
            &scope_id,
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
            &scope_id,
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
            &scope_id,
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
            &scope_id,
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

fn intake_prepare(
    conn: &mut rusqlite::Connection,
    raw: RawDraft,
    actor: &Actor,
    via: Via,
    decision: Option<AgentDecision>,
    _judge: FakeJudge,
) -> Result<IntakeStep, exec_memory_protocol::MemoryProtocolError> {
    let read_ref = decision
        .as_ref()
        .and_then(|decision| decision.target_id.as_deref())
        .map(|id| {
            exec_memoryd::db::queries_memory::get_memory(conn, id, raw.scope_id.as_deref())
                .unwrap()
                .read_ref
                .unwrap()
        });
    let checkout = memory_v2::project(conn, "proj_agent_intake");
    exec_memoryd::intake::checked::prepare(
        conn,
        raw,
        actor,
        via,
        decision,
        None,
        &exec_memoryd::judge::gates::Gates::default(),
        Some(exec_memory_protocol::CheckedWrite {
            checkout: Some(checkout),
            read_ref,
            operation_id: uuid::Uuid::new_v4().to_string(),
            dry_run: false,
        }),
    )
}

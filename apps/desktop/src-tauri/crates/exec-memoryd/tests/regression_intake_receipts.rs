//! Intake repeats reuse durable outcomes before duplicate detection or stale-token checks.
use exec_memory_protocol::{
    Actor, AgentDecision, CheckedWrite, DecisionAction, IntakeStep, MemoryScopeKind, RawDraft,
    RememberOutcome, Via,
};
use exec_memoryd::{
    db::{
        self,
        queries_memory::{create, get_memory},
    },
    intake::checked,
    judge::gates::Gates,
};
use rusqlite::Connection;

fn fixture() -> (tempfile::TempDir, Connection) {
    let root = tempfile::tempdir().unwrap();
    let notes = root.path().join("notes");
    let recovery = root.path().join("recovery");
    std::fs::create_dir(&notes).unwrap();
    std::fs::create_dir(&recovery).unwrap();
    let mut conn = Connection::open_in_memory().unwrap();
    db::run_migrations(&mut conn).unwrap();
    db::note_runtime::configure(&conn, &notes, &recovery).unwrap();
    (root, conn)
}
fn raw(title: &str, line: &str) -> RawDraft {
    RawDraft {
        title: title.into(),
        lines: vec![line.into()],
        labels: vec![],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::UserGlobal,
        scope_id: None,
    }
}
fn context(id: &str) -> CheckedWrite {
    CheckedWrite {
        checkout: None,
        read_ref: None,
        operation_id: id.into(),
        dry_run: false,
    }
}
fn outcome(step: IntakeStep) -> RememberOutcome {
    match step {
        IntakeStep::Done { outcome } => outcome,
        _ => panic!("unexpected classifier request"),
    }
}

#[test]
fn created_intake_retry_stays_created_and_does_not_confirm() {
    let (_root, mut conn) = fixture();
    let context = context("remember-created");
    let first = outcome(
        checked::prepare(
            &mut conn,
            raw("New memory", "One fact"),
            &Actor::user(),
            Via::Mcp,
            None,
            None,
            &Gates::default(),
            Some(context.clone()),
        )
        .unwrap(),
    );
    let RememberOutcome::Created { memory: first } = first else {
        panic!("expected creation")
    };
    let second = outcome(
        checked::prepare(
            &mut conn,
            raw("New memory", "One fact"),
            &Actor::user(),
            Via::Mcp,
            None,
            None,
            &Gates::default(),
            Some(context),
        )
        .unwrap(),
    );
    let RememberOutcome::Created { memory: second } = second else {
        panic!("retry changed creation into another outcome")
    };
    assert_eq!(first.id, second.id);
    assert_eq!(second.revision, 1);
    assert_eq!(second.confirmed_count, 0);
}
#[test]
fn exact_confirmation_retry_counts_once() {
    let (_root, mut conn) = fixture();
    let draft =
        exec_memory_protocol::MemoryDraft::tidy(raw("Existing memory", "One fact")).unwrap();
    let original = create(&conn, &draft, &Actor::user(), Via::Ui, None, None).unwrap();
    let context = context("remember-exact");
    for _ in 0..2 {
        assert!(matches!(
            outcome(
                checked::prepare(
                    &mut conn,
                    raw("Existing memory", "One fact"),
                    &Actor::user(),
                    Via::Mcp,
                    None,
                    None,
                    &Gates::default(),
                    Some(context.clone())
                )
                .unwrap()
            ),
            RememberOutcome::Confirmed { .. }
        ));
    }
    assert_eq!(
        get_memory(&conn, &original.id, None)
            .unwrap()
            .confirmed_count,
        1
    );
}
#[test]
fn target_only_archive_retry_uses_receipt_before_original_token() {
    let (_root, mut conn) = fixture();
    let draft = exec_memory_protocol::MemoryDraft::tidy(raw("Archive me", "A fact")).unwrap();
    let original = create(&conn, &draft, &Actor::user(), Via::Ui, None, None).unwrap();
    let mut context = context("archive-once");
    context.read_ref = original.read_ref.clone();
    let decision = AgentDecision {
        action: DecisionAction::Archive,
        target_id: Some(original.id.clone()),
    };
    for _ in 0..2 {
        let result = outcome(
            checked::prepare(
                &mut conn,
                raw("", ""),
                &Actor::user(),
                Via::Mcp,
                Some(decision.clone()),
                None,
                &Gates::default(),
                Some(context.clone()),
            )
            .unwrap(),
        );
        let RememberOutcome::Archived { memory } = result else {
            panic!("expected archive")
        };
        assert_eq!(memory.revision, 2);
    }
}
#[test]
fn appended_intake_retry_returns_same_added_lines() {
    let (_root, mut conn) = fixture();
    let draft =
        exec_memory_protocol::MemoryDraft::tidy(raw("Append detail", "First fact")).unwrap();
    let original = create(&conn, &draft, &Actor::user(), Via::Ui, None, None).unwrap();
    let mut context = context("append-once");
    context.read_ref = original.read_ref.clone();
    let decision = AgentDecision {
        action: DecisionAction::Append,
        target_id: Some(original.id.clone()),
    };
    for _ in 0..2 {
        let result = outcome(
            checked::prepare(
                &mut conn,
                raw("Append detail", "Second fact"),
                &Actor::user(),
                Via::Mcp,
                Some(decision.clone()),
                None,
                &Gates::default(),
                Some(context.clone()),
            )
            .unwrap(),
        );
        let RememberOutcome::Extended {
            memory,
            added_lines,
        } = result
        else {
            panic!("expected extension")
        };
        assert_eq!(memory.revision, 2);
        assert_eq!(added_lines, vec!["Second fact"]);
    }
}
#[test]
fn legacy_target_write_without_read_preconditions_needs_decision() {
    let (_root, mut conn) = fixture();
    let draft = exec_memory_protocol::MemoryDraft::tidy(raw("Legacy", "First fact")).unwrap();
    let original = create(&conn, &draft, &Actor::user(), Via::Ui, None, None).unwrap();
    let result = outcome(
        checked::prepare(
            &mut conn,
            raw("Legacy", "Second fact"),
            &Actor::user(),
            Via::Mcp,
            Some(AgentDecision {
                action: DecisionAction::Append,
                target_id: Some(original.id.clone()),
            }),
            None,
            &Gates::default(),
            None,
        )
        .unwrap(),
    );
    assert!(matches!(result, RememberOutcome::NeedsDecision { .. }));
    assert_eq!(
        get_memory(&conn, &original.id, None).unwrap().body,
        "First fact"
    );
}

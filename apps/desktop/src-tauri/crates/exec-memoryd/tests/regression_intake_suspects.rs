//! Archived memories remain suspects when an agent varies case and labels.

use exec_memory_protocol::{
    Actor, IntakeStep, MemoryDraft, MemoryScopeKind, RawDraft, RememberOutcome, Via,
};
use exec_memoryd::db::queries_memory::insert_memory;
use exec_memoryd::db::queries_memory_state::archive_memory;
use exec_memoryd::intake::{intake_prepare, FakeJudge};

#[path = "support/memory_v2.rs"]
mod memory_v2;

fn raw_draft(scope_id: &str, title: &str, line: &str, label: &str) -> RawDraft {
    RawDraft {
        title: title.into(),
        lines: vec![line.into()],
        labels: vec![label.into()],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::Project,
        scope_id: Some(scope_id.into()),
    }
}

#[test]
fn archived_title_match_is_case_insensitive_even_without_shared_labels() {
    let mut conn = memory_v2::migrated_database();
    let scope_id = memory_v2::project(&conn, "suspects").project_id;
    let archived = insert_memory(
        &mut conn,
        &MemoryDraft::tidy(raw_draft(
            &scope_id,
            "Store Access Tokens Outside the Repository",
            "Never commit secrets to source control.",
            "security",
        ))
        .unwrap(),
        &Actor::user(),
        Via::Ui,
        None,
    )
    .unwrap();
    archive_memory(&mut conn, &archived.id, &Actor::user(), Via::Ui).unwrap();

    let result = intake_prepare(
        &mut conn,
        raw_draft(
            &scope_id,
            "Keep access tokens out of git",
            "Place credential files elsewhere.",
            "credential",
        ),
        &Actor::agent(Some("codex".into())),
        Via::Mcp,
        None,
        FakeJudge::unavailable(),
    )
    .unwrap();

    let IntakeStep::Done {
        outcome: RememberOutcome::NeedsDecision { similar },
    } = result
    else {
        panic!("an archived paraphrase needs a decision rather than a new memory");
    };
    assert_eq!(similar.len(), 1);
    assert_eq!(similar[0].id, archived.id);
}

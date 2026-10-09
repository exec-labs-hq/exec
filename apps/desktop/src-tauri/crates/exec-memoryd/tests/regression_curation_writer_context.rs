//! L4 writer requests include bounded scope-safe similar memory cards.

use exec_memory_protocol::{
    Actor, CurationStep, MemoryDraft, MemoryScopeKind, MemoryStatus, RawDraft, Via,
};
use exec_memoryd::curation::checkpoint;
use exec_memoryd::curation::write_stage::L4;
use exec_memoryd::curation::{curation_next, CurationGates};
use exec_memoryd::db::queries_memory::insert_memory;
use exec_memoryd::db::queries_memory_state::archive_memory;
use exec_memoryd::db::queries_trajectory::insert_or_get_trajectory;
use exec_memoryd::queue::job::enqueue_curation;
use serde_json::json;

#[path = "support/memory_v2.rs"]
mod memory_v2;

fn memory(title: &str, scope_id: &str) -> MemoryDraft {
    MemoryDraft::tidy(RawDraft {
        title: title.into(),
        lines: vec!["Add the missing build dependency before running the verification.".into()],
        labels: vec!["build".into(), "dependency".into()],
        applies_when: Some("when a build reports a missing dependency".into()),
        refs: vec![],
        scope_kind: MemoryScopeKind::Project,
        scope_id: Some(scope_id.into()),
    })
    .unwrap()
}

fn queued_l4_job(conn: &mut rusqlite::Connection) -> String {
    let proj_context = memory_v2::project(conn, "proj_context").project_id;

    let trajectory = insert_or_get_trajectory(
        conn,
        "user",
        "codex",
        "writer-context",
        Some(proj_context.as_str()),
        "workspace",
        1,
        "full_auto",
        "Writer context regression",
    )
    .unwrap();
    let job_id = enqueue_curation(conn, &trajectory.id, 10).unwrap();
    checkpoint::save(
        conn,
        &job_id,
        "writer-context-fingerprint",
        L4,
        &json!({
            "story": {
                "scope_kind": "project",
                "scope_id": proj_context.as_str(),
                "events": [{
                    "id": "event-1",
                    "text": "The build failed because a dependency was missing. Adding it fixed verification."
                }]
            }
        }),
    )
    .unwrap();
    job_id
}

#[test]
fn l4_includes_relevant_same_scope_active_and_archived_cards_only() {
    let mut conn = memory_v2::migrated_database();
    let proj_context = memory_v2::project(&conn, "proj_context").project_id;
    let proj_foreign = memory_v2::project(&conn, "proj_foreign").project_id;
    let active = insert_memory(
        &mut conn,
        &memory("Add the missing build dependency", proj_context.as_str()),
        &Actor::user(),
        Via::Ui,
        None,
    )
    .unwrap();
    let archived = insert_memory(
        &mut conn,
        &memory("Repair an archived dependency issue", proj_context.as_str()),
        &Actor::user(),
        Via::Ui,
        None,
    )
    .unwrap();
    archive_memory(&mut conn, &archived.id, &Actor::user(), Via::Ui).unwrap();
    let foreign = insert_memory(
        &mut conn,
        &memory("Add the missing build dependency", proj_foreign.as_str()),
        &Actor::user(),
        Via::Ui,
        None,
    )
    .unwrap();
    let job_id = queued_l4_job(&mut conn);

    let CurationStep::Write {
        job_id: emitted,
        request,
        ..
    } = curation_next(&mut conn, &CurationGates::default(), Some("test-model")).unwrap()
    else {
        panic!("L4 should emit a writer request");
    };

    let ids = request
        .similar
        .iter()
        .map(|memory| memory.id.as_str())
        .collect::<Vec<_>>();
    assert_eq!(emitted, job_id);
    assert!(ids.contains(&active.id.as_str()));
    assert!(ids.contains(&archived.id.as_str()));
    assert!(!ids.contains(&foreign.id.as_str()));
    assert!(request.similar.len() <= 10);
    assert!(request
        .similar
        .iter()
        .any(|memory| memory.id == archived.id && memory.status == MemoryStatus::Archived));
}

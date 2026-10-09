//! Background lessons stay in their source project until a person broadens them.

use exec_memoryd::curation::{checkpoint, write_stage};
use exec_memoryd::db::queries_trajectory::insert_or_get_trajectory;
use exec_memoryd::queue::job::enqueue_curation;
use serde_json::{json, Value};

#[path = "support/memory_v2.rs"]
mod memory_v2;

fn advance(scope_hint: &str, has_project: bool) -> (Value, Value, Option<String>) {
    let mut conn = memory_v2::migrated_database();
    let project_id = has_project.then(|| memory_v2::project(&conn, "scope-default").project_id);
    let trajectory = insert_or_get_trajectory(
        &mut conn,
        "user",
        "pi",
        "scope-default",
        project_id.as_deref(),
        "workspace",
        1,
        "full_auto",
        "Scope default regression",
    )
    .unwrap();
    let job_id = enqueue_curation(&mut conn, &trajectory.id, 10).unwrap();
    checkpoint::save(
        &conn,
        &job_id,
        "fingerprint",
        "l3",
        &json!({ "triage": { "scope": scope_hint } }),
    )
    .unwrap();
    conn.execute(
        "UPDATE sync_queue SET status = 'running', stage = 'l3' WHERE id = ?1",
        [&job_id],
    )
    .unwrap();
    let before = checkpoint::load(&conn, &job_id).unwrap().unwrap();
    write_stage::advance_l3(
        &mut conn,
        &job_id,
        &trajectory.id,
        "fingerprint",
        Some(&before),
    )
    .unwrap();
    let after = checkpoint::load(&conn, &job_id)
        .unwrap()
        .map_or(Value::Null, |checkpoint| checkpoint.data);
    let result: String = conn
        .query_row(
            "SELECT result_json FROM sync_queue WHERE id = ?1",
            [&job_id],
            |row| row.get(0),
        )
        .unwrap();
    (after, serde_json::from_str(&result).unwrap(), project_id)
}

#[test]
fn portable_classifier_hint_does_not_broaden_a_project_story() {
    let (checkpoint, _, project_id) = advance("everywhere", true);
    assert_eq!(
        checkpoint.pointer("/story/scope_kind"),
        Some(&json!("project"))
    );
    assert_eq!(
        checkpoint.pointer("/story/scope_id"),
        Some(&json!(project_id.unwrap()))
    );
    assert_eq!(
        checkpoint.pointer("/triage/scope"),
        Some(&json!("everywhere"))
    );
}

#[test]
fn a_projectless_portable_story_can_remain_personal() {
    let (checkpoint, _, _) = advance("everywhere", false);
    assert_eq!(
        checkpoint.pointer("/story/scope_kind"),
        Some(&json!("user_global"))
    );
    assert_eq!(checkpoint.pointer("/story/scope_id"), Some(&Value::Null));
}

#[test]
fn a_project_lesson_without_a_project_still_fails_closed() {
    let (_, result, _) = advance("project", false);
    assert_eq!(
        result.get("gate_reason"),
        Some(&json!("missing_project_scope"))
    );
}

#[test]
fn an_invalid_classifier_scope_still_fails_closed() {
    let (_, result, _) = advance("invalid", true);
    assert_eq!(result.get("gate_reason"), Some(&json!("invalid_scope")));
}

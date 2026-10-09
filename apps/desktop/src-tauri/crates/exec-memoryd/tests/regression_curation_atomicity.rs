//! Curation checkpoint, queue, and trajectory state must move together.

use exec_memoryd::curation::{checkpoint, write_stage};
use exec_memoryd::db::queries_trajectory::insert_or_get_trajectory;
use exec_memoryd::queue::job::enqueue_curation;
use serde_json::json;

#[path = "support/memory_v2.rs"]
mod memory_v2;

fn running_l3_job() -> (memory_v2::TestDatabase, String, String) {
    let mut conn = memory_v2::migrated_database();
    let proj_atomicity = memory_v2::project(&conn, "proj_atomicity").project_id;
    let trajectory = insert_or_get_trajectory(
        &mut conn,
        "user",
        "codex",
        "atomicity-regression",
        Some(proj_atomicity.as_str()),
        "workspace",
        1,
        "full_auto",
        "Atomicity regression",
    )
    .unwrap();
    let job_id = enqueue_curation(&mut conn, &trajectory.id, 10).unwrap();
    checkpoint::save(
        &conn,
        &job_id,
        "fingerprint",
        "l3",
        &json!({ "triage": { "scope": "project" } }),
    )
    .unwrap();
    conn.execute(
        "UPDATE sync_queue SET status = 'running', stage = 'l3' WHERE id = ?1",
        [&job_id],
    )
    .unwrap();
    (conn, job_id, trajectory.id)
}

#[test]
fn failed_l4_queue_transition_preserves_l3_checkpoint() {
    let (mut conn, job_id, trajectory_id) = running_l3_job();
    conn.execute_batch(
        "CREATE TRIGGER fail_l4_queue BEFORE UPDATE OF stage ON sync_queue
         WHEN NEW.stage = 'l4' BEGIN SELECT RAISE(FAIL, 'queue transition failed'); END;",
    )
    .unwrap();
    let before = checkpoint::load(&conn, &job_id).unwrap().unwrap();

    assert!(write_stage::advance_l3(
        &mut conn,
        &job_id,
        &trajectory_id,
        "fingerprint",
        Some(&before),
    )
    .is_err());

    let after = checkpoint::load(&conn, &job_id).unwrap().unwrap();
    let queue_stage: String = conn
        .query_row(
            "SELECT stage FROM sync_queue WHERE id = ?1",
            [&job_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(after.stage, "l3");
    assert_eq!(queue_stage, "l3");
}

#[test]
fn failed_terminal_completion_preserves_checkpoint_and_trajectory() {
    let (mut conn, job_id, _) = running_l3_job();
    conn.execute_batch(
        "CREATE TRIGGER fail_terminal_queue BEFORE UPDATE OF status ON sync_queue
         WHEN NEW.status = 'complete' BEGIN SELECT RAISE(FAIL, 'completion failed'); END;",
    )
    .unwrap();

    assert!(
        checkpoint::finish_terminal(&mut conn, &job_id, json!({ "gate_reason": "test" }), 42)
            .is_err()
    );

    let checkpoint = checkpoint::load(&conn, &job_id).unwrap().unwrap();
    let (queue_stage, judged_at): (String, Option<i64>) = conn
        .query_row(
            "SELECT q.stage, t.judged_at FROM sync_queue q JOIN trajectories t ON t.id = q.subject_id WHERE q.id = ?1",
            [&job_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(checkpoint.stage, "l3");
    assert_eq!(queue_stage, "l3");
    assert_eq!(judged_at, None);
}

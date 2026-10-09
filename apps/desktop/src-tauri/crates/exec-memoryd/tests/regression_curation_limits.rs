//! Curation reserves paid work before emitting a daemon-executed stage.

use std::sync::{Arc, Barrier};
use std::thread;
use std::time::Duration;

use chrono::Utc;
use exec_memory_protocol::{CurationStep, SettingsPatch};
use exec_memoryd::curation::checkpoint;
use exec_memoryd::curation::write_stage::L4;
use exec_memoryd::curation::{curation_next, CurationGates};
use exec_memoryd::db::migrate::run_migrations;
use exec_memoryd::db::queries_judgment::local_day;
use exec_memoryd::db::queries_judgment::try_reserve_writer_run;
use exec_memoryd::db::queries_settings::update_settings;
use exec_memoryd::db::queries_trajectory::insert_or_get_trajectory;
use exec_memoryd::queue::job::enqueue_curation;
use serde_json::json;

#[path = "support/memory_v2.rs"]
mod memory_v2;

fn queued_job(conn: &mut rusqlite::Connection, session: &str) -> String {
    let proj_limits = memory_v2::project(conn, "proj_limits").project_id;

    let trajectory = insert_or_get_trajectory(
        conn,
        "user",
        "codex",
        session,
        Some(proj_limits.as_str()),
        "workspace",
        1,
        "full_auto",
        "Quota regression",
    )
    .unwrap();
    enqueue_curation(conn, &trajectory.id, 10).unwrap()
}

fn queued_l4_job(conn: &mut rusqlite::Connection, session: &str) -> String {
    let proj_limits = memory_v2::project(conn, "proj_limits").project_id;

    let job_id = queued_job(conn, session);
    checkpoint::save(
        conn,
        &job_id,
        "quota-fingerprint",
        L4,
        &json!({ "story": { "scope_kind": "project", "scope_id": proj_limits.as_str() } }),
    )
    .unwrap();
    job_id
}

fn limit_job(conn: &rusqlite::Connection, job_id: &str) -> (String, i64) {
    conn.query_row(
        "SELECT blocked_reason, not_before FROM sync_queue WHERE id = ?1",
        [job_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .unwrap()
}

#[test]
fn writer_limit_reserves_one_run_and_blocks_the_next_l4_job() {
    let mut conn = memory_v2::migrated_database();
    update_settings(
        &mut conn,
        SettingsPatch {
            lessons_per_day: Some(1),
            ..Default::default()
        },
    )
    .unwrap();
    let first_job = queued_l4_job(&mut conn, "writer-limit-first");
    let second_job = queued_l4_job(&mut conn, "writer-limit-second");
    let gates = CurationGates::default();

    assert!(matches!(
        curation_next(&mut conn, &gates, Some("test-model")).unwrap(),
        CurationStep::Write { job_id, .. } if job_id == first_job
    ));
    assert!(matches!(
        curation_next(&mut conn, &gates, Some("test-model")).unwrap(),
        CurationStep::Idle { .. }
    ));

    let runs: i64 = conn
        .query_row(
            "SELECT runs FROM writer_usage WHERE day = ?1",
            [local_day()],
            |row| row.get(0),
        )
        .unwrap();
    let (reason, not_before) = limit_job(&conn, &second_job);
    assert_eq!(runs, 1);
    assert_eq!(reason, "lesson_limit");
    assert!(not_before > Utc::now().timestamp());
}

#[test]
fn classifier_calls_are_not_capped_locally() {
    let mut conn = memory_v2::migrated_database();
    queued_job(&mut conn, "classifier-uncapped");
    conn.execute(
        "INSERT INTO judge_usage(day, calls, search_calls, cost_usd) VALUES (?1, 100000, 0, '0')",
        rusqlite::params![local_day()],
    )
    .unwrap();

    assert!(matches!(
        curation_next(&mut conn, &CurationGates::default(), Some("test-model")).unwrap(),
        CurationStep::Judge { .. }
    ));
}

#[test]
fn writer_reservation_is_atomic_across_database_connections() {
    let database = tempfile::NamedTempFile::new().unwrap();
    let path = database.path().to_path_buf();
    let mut bootstrap = rusqlite::Connection::open(&path).unwrap();
    run_migrations(&mut bootstrap).unwrap();
    drop(bootstrap);

    let workers = 4;
    let barrier = Arc::new(Barrier::new(workers + 1));
    let handles = (0..workers)
        .map(|_| {
            let barrier = Arc::clone(&barrier);
            let path = path.clone();
            thread::spawn(move || {
                let conn = rusqlite::Connection::open(path).unwrap();
                conn.busy_timeout(Duration::from_secs(1)).unwrap();
                barrier.wait();
                try_reserve_writer_run(&conn, 1).unwrap()
            })
        })
        .collect::<Vec<_>>();
    barrier.wait();

    let reserved = handles
        .into_iter()
        .map(|handle| handle.join().unwrap())
        .filter(|reserved| *reserved)
        .count();
    let conn = rusqlite::Connection::open(&path).unwrap();
    let runs: i64 = conn
        .query_row(
            "SELECT runs FROM writer_usage WHERE day = ?1",
            [local_day()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(reserved, 1);
    assert_eq!(runs, 1);
}

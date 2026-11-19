//! Shared fixtures for the external trajectory index tests.

use exec_memoryd::db::queries_trajectory::{
    insert_or_get_trajectory, insert_trajectory_event, list_trajectories, TrajectoryFilter,
};
use exec_memoryd::db::{run_runtime_migrations_with, trajectory_search};
use rusqlite::Connection;

pub fn open(projection: bool) -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    run_runtime_migrations_with(&mut conn, projection).unwrap();
    conn
}

pub fn session(conn: &mut Connection, name: &str) -> String {
    insert_or_get_trajectory(
        conn,
        "ns",
        "claude_code",
        name,
        None,
        "hash",
        1_700_000_000,
        "full",
        name,
    )
    .unwrap()
    .id
}

/// One active event with text, optionally replacing an older revision of the same logical key.
pub fn say(
    conn: &mut Connection,
    trajectory: &str,
    key: &str,
    revision: &str,
    text: &str,
) -> String {
    let sequence = conn
        .query_row("SELECT COUNT(*) FROM trajectory_events", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap() as u32;
    insert_trajectory_event(
        conn,
        trajectory,
        key,
        revision,
        sequence,
        1_700_000_000,
        "user_message",
        Some("user"),
        None,
        Some(text),
        None,
        revision,
        false,
        true,
    )
    .unwrap()
}

/// An event with no visible text, such as a tool call that has not produced output yet.
pub fn silent(conn: &mut Connection, trajectory: &str, key: &str) {
    insert_trajectory_event(
        conn,
        trajectory,
        key,
        "r1",
        0,
        1_700_000_000,
        "tool_call",
        None,
        Some("shell"),
        None,
        None,
        key,
        false,
        true,
    )
    .unwrap();
}

pub fn found(conn: &Connection, query: &str) -> Vec<String> {
    let filter = TrajectoryFilter {
        query: Some(query),
        ..Default::default()
    };
    let mut ids: Vec<String> = list_trajectories(conn, &filter, 100, None)
        .unwrap()
        .0
        .into_iter()
        .map(|record| record.id)
        .collect();
    ids.sort();
    ids
}

pub fn build_to_ready(conn: &mut Connection) {
    trajectory_search::reconcile(conn, true, false).unwrap();
    for _ in 0..10_000 {
        match trajectory_search::backfill_batch(conn).unwrap() {
            trajectory_search::Progress::Ready => return,
            trajectory_search::Progress::More { .. } => {}
            trajectory_search::Progress::Idle => panic!("not building"),
        }
    }
    panic!("the build never finished");
}

pub fn integrity_ok(conn: &Connection) -> bool {
    conn.execute(
        "INSERT INTO trajectory_search(trajectory_search, rank) VALUES('integrity-check', 1)",
        [],
    )
    .is_ok()
}

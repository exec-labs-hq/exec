//! A persisted source whose adapter was retired (Command Code) must stop queueing
//! sync jobs, while everything it already imported stays readable.

use exec_memoryd::db::queries_source::upsert_source;
use exec_memoryd::db::queries_trajectory::insert_or_get_trajectory;
use exec_memoryd::queue::job::enqueue_all_sources;

#[path = "support/memory_v2.rs"]
mod memory_v2;

fn jobs_for(conn: &rusqlite::Connection, source_id: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM sync_queue WHERE source_id = ?1",
        [source_id],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn sync_all_retires_adapterless_sources_and_keeps_imported_chats() {
    let mut conn = memory_v2::migrated_database();
    let retired = upsert_source(
        &mut conn,
        "command_code",
        "local_filesystem",
        "harness_command_code",
        true,
        "tools_and_output",
    )
    .unwrap();
    let live = upsert_source(
        &mut conn,
        "codex",
        "local_filesystem",
        "harness_codex",
        true,
        "tools_and_output",
    )
    .unwrap();
    let chat = insert_or_get_trajectory(
        &mut conn,
        "user",
        "command_code",
        "session-1",
        None,
        "default",
        1,
        "complete",
        "Imported chat",
    )
    .unwrap();

    let queued = enqueue_all_sources(&mut conn, "manual_sync_all_now", 20).unwrap();

    assert_eq!(queued, 1, "only the source with an adapter is queued");
    assert_eq!(jobs_for(&conn, &retired), 0);
    assert_eq!(jobs_for(&conn, &live), 1);
    let enabled: i64 = conn
        .query_row(
            "SELECT enabled FROM sources WHERE id = ?1",
            [&retired],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(enabled, 0, "the retired source is disabled, not deleted");
    let kept: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM trajectories WHERE id = ?1",
            [&chat.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(kept, 1, "imported memories stay readable");

    // Repeating it is quiet: nothing new is queued for the retired row.
    assert_eq!(enqueue_all_sources(&mut conn, "again", 20).unwrap(), 1);
    assert_eq!(jobs_for(&conn, &retired), 0);
}

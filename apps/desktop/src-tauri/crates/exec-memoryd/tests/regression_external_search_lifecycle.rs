//! RFC-B3: turning the external trajectory index off, cutting over from the standalone one, and
//! proving the integrity check itself can fail.

use exec_memoryd::db::trajectory_search::{self as ts, Phase, Progress, SearchIndex};
use rusqlite::Connection;

use crate::support::trajectory_search::*;

const QUERIES: [&str; 8] = [
    "login",
    "Login ",
    "refact",
    "über",
    "naïve",
    "error code 5",
    "rust async",
    "zzz-none",
];

fn corpus(conn: &mut Connection, sessions: usize) {
    for n in 0..sessions {
        let id = session(conn, &format!("chat-{n}"));
        say(
            conn,
            &id,
            "m1",
            "r1",
            &format!("please fix the login bug number {n}"),
        );
        say(
            conn,
            &id,
            "m2",
            "r1",
            "we should refactor the parser; über naïve approach",
        );
        if n % 3 == 0 {
            say(
                conn,
                &id,
                "m3",
                "r1",
                "error code 5 from the rust async runtime",
            );
        }
        silent(conn, &id, "t1");
        // A revised message: only the current revision may match.
        say(conn, &id, "m4", "r1", "obsolete wording");
        say(conn, &id, "m4", "r2", "final wording");
    }
}

#[test]
fn switching_off_before_cutover_restores_the_previous_state_and_a_new_switch_on_rebuilds() {
    let mut conn = open(true);
    corpus(&mut conn, 20);
    build_to_ready(&mut conn);
    assert_eq!(ts::triggers_installed(&conn).unwrap(), 4);
    let before: Vec<_> = QUERIES.iter().map(|q| found(&conn, q)).collect();

    assert_eq!(ts::reconcile(&mut conn, false, false).unwrap(), Phase::Off);
    assert_eq!(ts::triggers_installed(&conn).unwrap(), 0);
    assert_eq!(
        ts::mapped_events(&conn).unwrap(),
        0,
        "a stale index is never kept"
    );
    assert_eq!(ts::index_in_use(&conn).unwrap(), SearchIndex::Standalone);
    assert_eq!(
        before,
        QUERIES.iter().map(|q| found(&conn, q)).collect::<Vec<_>>()
    );

    // Writes while off are not tracked, so turning it on again must catch up from nothing.
    let id = session(&mut conn, "while-off");
    say(&mut conn, &id, "m1", "r1", "login written while off");
    assert_eq!(
        ts::reconcile(&mut conn, true, false).unwrap(),
        Phase::Building
    );
    while ts::backfill_batch(&mut conn).unwrap() != Progress::Ready {}
    assert!(found(&conn, "login").contains(&id));
    assert!(integrity_ok(&conn));
}

#[test]
fn cutover_drops_the_standalone_index_for_good_and_writes_keep_working() {
    let mut conn = open(true);
    corpus(&mut conn, 12);
    let before: Vec<_> = QUERIES.iter().map(|q| found(&conn, q)).collect();
    build_to_ready(&mut conn);
    assert_eq!(
        ts::reconcile(&mut conn, true, true).unwrap(),
        Phase::Cutover
    );
    let standalone: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE name = 'trajectory_fts'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(standalone, 0);
    assert_eq!(
        before,
        QUERIES.iter().map(|q| found(&conn, q)).collect::<Vec<_>>()
    );

    let id = session(&mut conn, "after-cutover");
    say(&mut conn, &id, "m1", "r1", "login after cutover");
    assert!(found(&conn, "login").contains(&id));
    ts::delete_standalone_rows(&conn, "claude_code").unwrap(); // a no-op, not an error

    // The switch cannot bring the dropped index back, so turning it off changes nothing.
    assert_eq!(
        ts::reconcile(&mut conn, false, false).unwrap(),
        Phase::Cutover
    );
    assert_eq!(ts::triggers_installed(&conn).unwrap(), 4);
    assert!(found(&conn, "login").contains(&id));
}

#[test]
fn cutover_waits_for_a_complete_build() {
    let mut conn = open(true);
    corpus(&mut conn, 300);
    assert_eq!(
        ts::reconcile(&mut conn, true, true).unwrap(),
        Phase::Building
    );
    let standalone: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE name = 'trajectory_fts'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        standalone, 1,
        "nothing is dropped while the new index is incomplete"
    );
}

#[test]
fn the_integrity_check_used_above_really_fails_on_a_stale_index() {
    let mut conn = open(true);
    build_to_ready(&mut conn);
    let id = session(&mut conn, "stale");
    say(&mut conn, &id, "m1", "r1", "indexed text");
    assert!(integrity_ok(&conn));
    // Edit the text with the triggers gone: the index now describes text that no longer exists.
    for name in ["ai", "bd", "bu", "au"] {
        conn.execute_batch(&format!("DROP TRIGGER trajectory_search_{name};"))
            .unwrap();
    }
    conn.execute(
        "UPDATE trajectory_events SET content_redacted = 'different words'",
        [],
    )
    .unwrap();
    assert!(
        !integrity_ok(&conn),
        "a drifted index must be detected, or the checks above prove nothing"
    );
}

#[test]
fn nulling_content_redacted_or_renaming_event_id_unmaps_old_row_and_never_indexes_null_body() {
    let mut conn = open(true);
    build_to_ready(&mut conn);
    let id = session(&mut conn, "redacted-update");
    let event_id = exec_memoryd::db::queries_trajectory::insert_trajectory_event(
        &mut conn,
        &id,
        "m1",
        "r1",
        0,
        1_700_000_000,
        "tool_call",
        None,
        Some("uniquetitletoken"),
        Some("sensitivebodytoken"),
        None,
        "h1",
        false,
        true,
    )
    .unwrap();
    assert_eq!(found(&conn, "sensitivebodytoken"), vec![id.clone()]);
    assert_eq!(found(&conn, "uniquetitletoken"), vec![id.clone()]);
    assert_eq!(ts::mapped_events(&conn).unwrap(), 1);

    // Updating `content_redacted` to NULL must unmap the event and NOT leave `title` searchable.
    conn.execute(
        "UPDATE trajectory_events SET content_redacted = NULL WHERE id = ?1",
        [&event_id],
    )
    .unwrap();
    assert!(found(&conn, "sensitivebodytoken").is_empty());
    assert!(
        found(&conn, "uniquetitletoken").is_empty(),
        "NULL content_redacted must not remain indexed with empty body and searchable title"
    );
    assert_eq!(ts::mapped_events(&conn).unwrap(), 0);
    assert!(integrity_ok(&conn));

    // Restoring non-NULL text re-indexes, and updating `id` moves the map entry cleanly.
    conn.execute(
        "UPDATE trajectory_events SET content_redacted = 'restoredbodytoken' WHERE id = ?1",
        [&event_id],
    )
    .unwrap();
    assert_eq!(found(&conn, "restoredbodytoken"), vec![id.clone()]);
    assert_eq!(ts::mapped_events(&conn).unwrap(), 1);

    conn.execute(
        "UPDATE trajectory_events SET id = 'renamed-event-id' WHERE id = ?1",
        [&event_id],
    )
    .unwrap();
    assert_eq!(found(&conn, "restoredbodytoken"), vec![id]);
    assert_eq!(ts::mapped_events(&conn).unwrap(), 1);
    assert!(integrity_ok(&conn));
}

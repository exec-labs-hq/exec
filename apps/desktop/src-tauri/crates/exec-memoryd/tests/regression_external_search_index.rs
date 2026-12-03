//! RFC-B3: the external-content trajectory index answers exactly like the standalone one, stays in
//! step through every write, builds in resumable batches, and can be turned off or cut over.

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
fn an_unswitched_database_uses_standalone_search() {
    let conn = open(false);
    assert!(!ts::available(&conn).unwrap());
    assert_eq!(ts::phase(&conn).unwrap(), Phase::Off);
    assert_eq!(ts::index_in_use(&conn).unwrap(), SearchIndex::Standalone);
}

#[test]
fn enabling_projection_after_setup_does_not_advance_the_schema_ledger() {
    let mut conn = open(false);
    let receipt = |conn: &Connection| {
        conn.query_row(
            "SELECT version, checksum FROM memory_schema_migrations",
            [],
            |r| Ok((r.get::<_, u32>(0)?, r.get::<_, String>(1)?)),
        )
        .unwrap()
    };
    let initial_receipt = receipt(&conn);
    exec_memoryd::db::run_runtime_migrations_with(&mut conn, true).unwrap();
    assert!(ts::available(&conn).unwrap());
    exec_memoryd::db::run_runtime_migrations_with(&mut conn, false).unwrap();
    assert!(ts::available(&conn).unwrap());
    assert_eq!(receipt(&conn), initial_receipt);
    let versions: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_schema_migrations", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(versions, 1);
}

#[test]
fn search_results_are_identical_before_and_after_the_switch_over_to_the_new_index() {
    let mut conn = open(true);
    corpus(&mut conn, 450); // more events than one batch holds
    let before: Vec<_> = QUERIES.iter().map(|q| found(&conn, q)).collect();
    assert!(
        before.iter().any(|ids| !ids.is_empty()),
        "the corpus must match something"
    );
    assert_eq!(
        found(&conn, "obsolete"),
        Vec::<String>::new(),
        "a replaced revision never matches"
    );

    ts::reconcile(&mut conn, true, false).unwrap();
    assert_eq!(
        ts::index_in_use(&conn).unwrap(),
        SearchIndex::Standalone,
        "serving waits for the build"
    );
    let mut batches = 0;
    loop {
        batches += 1;
        match ts::backfill_batch(&mut conn).unwrap() {
            Progress::Ready => break,
            Progress::More { .. } => {}
            Progress::Idle => panic!("not building"),
        }
    }
    assert!(
        batches > 3,
        "the build must have taken several bounded batches, took {batches}"
    );
    assert_eq!(ts::index_in_use(&conn).unwrap(), SearchIndex::External);
    let after: Vec<_> = QUERIES.iter().map(|q| found(&conn, q)).collect();
    assert_eq!(before, after);
    assert!(
        integrity_ok(&conn),
        "the index agrees with the events it is built from"
    );
    let with_text: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM trajectory_events WHERE content_redacted IS NOT NULL",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(ts::mapped_events(&conn).unwrap(), with_text);
}

#[test]
fn a_build_resumes_from_its_cursor_and_is_idempotent() {
    let mut conn = open(true);
    corpus(&mut conn, 300);
    ts::reconcile(&mut conn, true, false).unwrap();
    assert!(matches!(
        ts::backfill_batch(&mut conn).unwrap(),
        Progress::More { .. }
    ));
    let first = ts::mapped_events(&conn).unwrap();
    assert!(first > 0 && first <= ts::BATCH_EVENTS as i64);
    // A restart reconciles again and must neither redo nor skip work.
    assert_eq!(
        ts::reconcile(&mut conn, true, false).unwrap(),
        Phase::Building
    );
    while ts::backfill_batch(&mut conn).unwrap() != Progress::Ready {}
    assert!(integrity_ok(&conn));
    assert_eq!(ts::backfill_batch(&mut conn).unwrap(), Progress::Idle);
}

#[test]
fn events_written_while_building_are_indexed_once_by_the_triggers() {
    let mut conn = open(true);
    let early = session(&mut conn, "early");
    say(&mut conn, &early, "m1", "r1", "alpha before the switch");
    ts::reconcile(&mut conn, true, false).unwrap();
    let late = session(&mut conn, "late");
    say(&mut conn, &late, "m1", "r1", "alpha after the switch");
    while ts::backfill_batch(&mut conn).unwrap() != Progress::Ready {}
    assert!(integrity_ok(&conn));
    assert_eq!(found(&conn, "alpha").len(), 2);
    assert_eq!(
        ts::mapped_events(&conn).unwrap(),
        2,
        "no event is indexed twice"
    );
}

#[test]
fn deleting_a_chat_removes_its_text_from_the_new_index() {
    let mut conn = open(true);
    build_to_ready(&mut conn);
    let keep = session(&mut conn, "keep");
    let drop = session(&mut conn, "drop");
    say(&mut conn, &keep, "m1", "r1", "shared secret phrase");
    say(&mut conn, &drop, "m1", "r1", "shared secret phrase");
    assert_eq!(found(&conn, "secret").len(), 2);
    conn.execute("DELETE FROM trajectories WHERE id = ?1", [&drop])
        .unwrap();
    assert_eq!(found(&conn, "secret"), vec![keep]);
    assert_eq!(
        ts::mapped_events(&conn).unwrap(),
        1,
        "the cascade took the map row with it"
    );
    assert!(integrity_ok(&conn));
}

#[test]
fn changing_an_events_text_moves_the_match_with_it() {
    let mut conn = open(true);
    build_to_ready(&mut conn);
    let id = session(&mut conn, "edit");
    let event = say(&mut conn, &id, "m1", "r1", "needle one");
    conn.execute(
        "UPDATE trajectory_events SET content_redacted = 'haystack two' WHERE id = ?1",
        [&event],
    )
    .unwrap();
    assert!(found(&conn, "needle").is_empty());
    assert_eq!(found(&conn, "haystack"), vec![id.clone()]);
    // An event that had no text gains some.
    silent(&mut conn, &id, "t9");
    conn.execute(
        "UPDATE trajectory_events SET content_redacted = 'late arrival' WHERE logical_key = 't9'",
        [],
    )
    .unwrap();
    assert_eq!(found(&conn, "arrival"), vec![id]);
    assert!(integrity_ok(&conn));
}

#[test]
fn writes_between_batches_on_both_sides_of_the_cursor_leave_the_index_exact() {
    let mut conn = open(true);
    corpus(&mut conn, 300);
    ts::reconcile(&mut conn, true, false).unwrap();
    assert!(matches!(
        ts::backfill_batch(&mut conn).unwrap(),
        Progress::More { .. }
    ));
    let ids: Vec<String> = conn
        .prepare("SELECT id FROM trajectory_events WHERE content_redacted IS NOT NULL ORDER BY id")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    // The first batch visited the lowest ids; the last ids are still ahead of the cursor.
    let (behind, ahead) = (&ids[0], &ids[ids.len() - 1]);
    for id in [behind, ahead] {
        conn.execute(
            "UPDATE trajectory_events SET content_redacted = 'zebra marker' WHERE id = ?1",
            [id],
        )
        .unwrap();
    }
    conn.execute(
        "DELETE FROM trajectory_events WHERE id IN (?1, ?2)",
        [&ids[1], &ids[ids.len() - 2]],
    )
    .unwrap();
    let late = session(&mut conn, "late");
    say(&mut conn, &late, "m1", "r1", "zebra marker in a new chat");
    while ts::backfill_batch(&mut conn).unwrap() != Progress::Ready {}
    assert!(integrity_ok(&conn));
    let hits: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM trajectory_search WHERE trajectory_search MATCH 'zebra'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        hits, 3,
        "the two edited events and the new one, each exactly once"
    );
    assert!(!found(&conn, "zebra").is_empty());
    assert_eq!(
        ts::mapped_events(&conn).unwrap() as usize,
        ids.len() - 2 + 1,
        "deleted events left the map, the new one joined it, nothing doubled"
    );
}

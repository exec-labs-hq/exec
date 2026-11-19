//! RFC-B3: the external index survives a backup restore that renumbers rowids, and cutover returns
//! the space the second copy of every message used.

use exec_memoryd::db::trajectory_search as ts;
use rusqlite::Connection;

use crate::support::trajectory_search::*;

fn on_disk(path: &std::path::Path) -> Connection {
    let mut conn = Connection::open(path).unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")
        .unwrap();
    exec_memoryd::db::run_runtime_migrations_with(&mut conn, true).unwrap();
    conn
}

fn paragraph(n: usize) -> String {
    let words = [
        "build", "failure", "retry", "socket", "parser", "login", "token", "cache", "queue",
        "stream",
    ];
    (0..180)
        .map(|i| words[(n * 7 + i * 3) % words.len()])
        .collect::<Vec<_>>()
        .join(" ")
}

fn used_pages(conn: &Connection) -> i64 {
    let total: i64 = conn
        .query_row("PRAGMA page_count", [], |r| r.get(0))
        .unwrap();
    let free: i64 = conn
        .query_row("PRAGMA freelist_count", [], |r| r.get(0))
        .unwrap();
    total - free
}

fn seed(conn: &mut Connection, sessions: usize, per_session: usize) {
    for s in 0..sessions {
        let id = session(conn, &format!("chat-{s}"));
        for e in 0..per_session {
            say(
                conn,
                &id,
                &format!("m{e}"),
                "r1",
                &format!("{} marker{s}x{e}", paragraph(s + e)),
            );
        }
    }
}

#[test]
fn a_vacuumed_restore_that_renumbers_rowids_still_searches_correctly() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = on_disk(&dir.path().join("exec.db"));
    seed(&mut conn, 12, 40);
    build_to_ready(&mut conn);
    // Delete the early events so the copy's rowids shift under the text-keyed table.
    conn.execute(
        "DELETE FROM trajectories WHERE native_session_id IN ('chat-0','chat-1','chat-2')",
        [],
    )
    .unwrap();
    let live: Vec<_> = ["marker5x7", "marker9x30", "marker1x1"]
        .iter()
        .map(|q| found(&conn, q))
        .collect();

    let copy_path = dir.path().join("restored.db");
    conn.execute("VACUUM INTO ?1", [copy_path.to_str().unwrap()])
        .unwrap();
    let restored = Connection::open(&copy_path).unwrap();
    restored.execute_batch("PRAGMA foreign_keys = ON;").unwrap();

    assert!(
        integrity_ok(&restored),
        "the index still agrees with the restored events"
    );
    let after: Vec<_> = ["marker5x7", "marker9x30", "marker1x1"]
        .iter()
        .map(|q| found(&restored, q))
        .collect();
    assert_eq!(live, after);
    assert_eq!(live[0].len(), 1);
    assert!(
        live[2].is_empty(),
        "a deleted chat stays gone after the restore"
    );
}

#[test]
fn cutover_returns_the_space_of_the_second_copy_of_every_message() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = on_disk(&dir.path().join("exec.db"));
    seed(&mut conn, 60, 50);
    build_to_ready(&mut conn);
    let probe = found(&conn, "marker30x25");
    assert_eq!(probe.len(), 1);

    let before = used_pages(&conn);
    ts::reconcile(&mut conn, true, true).unwrap();
    let after = used_pages(&conn);
    let saved = 100.0 * (before - after) as f64 / before as f64;
    println!("used pages {before} -> {after} ({saved:.1}% smaller) for 3000 events");
    assert!(
        saved > 25.0,
        "cutover must give back a large share of the database, gave {saved:.1}%"
    );
    assert_eq!(found(&conn, "marker30x25"), probe);
    assert!(integrity_ok(&conn));
}

/// Evidence run on a copy of a real `exec.db`, never the live file:
/// `EXEC_REAL_DB_COPY=/path/to/copy cargo test -p exec-memoryd --test integration real_database -- --ignored --nocapture`
#[test]
#[ignore = "needs a copy of a real exec.db"]
fn real_database_copy_keeps_every_answer_and_gives_back_space() {
    let path = std::env::var("EXEC_REAL_DB_COPY").expect("EXEC_REAL_DB_COPY");
    let started = std::time::Instant::now();
    let mut conn = Connection::open(&path).unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")
        .unwrap();
    exec_memoryd::db::run_runtime_migrations_with(&mut conn, true).unwrap();
    let queries = [
        "error",
        "build",
        "login",
        "test",
        "rust",
        "memory",
        "python",
        "fix auth",
        "http",
        "git commit",
        "cargo test",
        "refactor",
        "über",
        "typescript config",
    ];
    let standalone: Vec<_> = queries.iter().map(|q| found(&conn, q)).collect();
    let events: i64 = conn
        .query_row("SELECT COUNT(*) FROM trajectory_events", [], |r| r.get(0))
        .unwrap();
    let pages_before = used_pages(&conn);

    ts::reconcile(&mut conn, true, false).unwrap();
    let mut batches = 0u64;
    let mut slowest = (std::time::Duration::ZERO, 0u64);
    let mut over_a_second = 0u32;
    loop {
        let tick = std::time::Instant::now();
        let step = ts::backfill_batch(&mut conn).unwrap();
        let took = tick.elapsed();
        batches += 1;
        over_a_second += u32::from(took > std::time::Duration::from_secs(1));
        if took > slowest.0 {
            slowest = (took, batches);
        }
        if step == ts::Progress::Ready {
            break;
        }
    }
    println!(
        "{events} events built in {batches} batches, slowest write {:?} (batch {}), {over_a_second} over 1s, total {:?}",
        slowest.0,
        slowest.1,
        started.elapsed()
    );
    let external: Vec<_> = queries.iter().map(|q| found(&conn, q)).collect();
    assert_eq!(
        standalone, external,
        "every answer must match the standalone index"
    );
    println!(
        "{} of {} queries returned results",
        external.iter().filter(|r| !r.is_empty()).count(),
        queries.len()
    );

    let pages_ready = used_pages(&conn);
    ts::reconcile(&mut conn, true, true).unwrap();
    let pages_after = used_pages(&conn);
    let page: i64 = conn
        .query_row("PRAGMA page_size", [], |r| r.get(0))
        .unwrap();
    println!(
        "used pages: before {pages_before} ({} MiB), both indexes {pages_ready}, after cutover {pages_after} ({} MiB), net {:.1}%",
        pages_before * page / 1_048_576,
        pages_after * page / 1_048_576,
        100.0 * (pages_before - pages_after) as f64 / pages_before as f64
    );
    assert_eq!(
        queries.iter().map(|q| found(&conn, q)).collect::<Vec<_>>(),
        standalone
    );
    assert!(pages_after < pages_before);
}

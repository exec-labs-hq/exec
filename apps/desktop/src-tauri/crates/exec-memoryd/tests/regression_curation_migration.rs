//! Upgrading carries finished-without-result attempts over and keeps migration receipts.
use exec_memoryd::db::run_runtime_migrations;
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};

fn version_three_database() -> (Connection, [(i64, &'static str); 3]) {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE memory_schema_migrations(version INTEGER PRIMARY KEY,
        checksum TEXT NOT NULL,applied_at INTEGER NOT NULL)",
    )
    .unwrap();
    let prior = [
        (1, include_str!("../migrations/0001_exec_db_baseline.sql")),
        (2, include_str!("../migrations/0002_note_search.sql")),
        (
            3,
            include_str!("../migrations/0003_recovery_state_index.sql"),
        ),
    ];
    for (version, sql) in prior {
        conn.execute_batch(sql).unwrap();
        conn.execute(
            "INSERT INTO memory_schema_migrations VALUES(?1,?2,123)",
            params![version, format!("{:x}", Sha256::digest(sql.as_bytes()))],
        )
        .unwrap();
    }
    (conn, prior)
}

fn chat(conn: &Connection, id: &str, judged_at: Option<i64>) {
    conn.execute(
        "INSERT INTO trajectories(id,os_user_namespace,harness_id,native_session_id,
         workspace_path_hash,started_at,outcome,coverage,title,judged_at)
         VALUES(?1,'user','pi',?1,'hash',1,'unknown','full','Chat',?2)",
        params![id, judged_at],
    )
    .unwrap();
}

fn attempt(
    conn: &Connection,
    id: &str,
    chat: &str,
    status: &str,
    diagnostic: Option<&str>,
    at: i64,
) {
    conn.execute(
        "INSERT INTO sync_queue(id,work_kind,subject_id,reason,status,diagnostic_code,created_at,updated_at)
         VALUES(?1,'curate_trajectory',?2,'test',?3,?4,?5,?5)",
        params![id, chat, status, diagnostic, at],
    )
    .unwrap();
}

fn hold(conn: &Connection, chat: &str) -> Option<(String, String)> {
    let (kind, code): (Option<String>, Option<String>) = conn
        .query_row(
            "SELECT processing_hold, processing_hold_code FROM trajectories WHERE id = ?1",
            [chat],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    kind.map(|kind| (kind, code.unwrap_or_default()))
}

#[test]
fn version_three_upgrade_backfills_holds_and_preserves_receipts() {
    let (mut conn, prior) = version_three_database();
    for id in ["unknown", "failed", "skipped", "retried", "judged", "fresh"] {
        chat(&conn, id, (id == "judged").then_some(500));
    }
    attempt(
        &conn,
        "a",
        "unknown",
        "failed",
        Some("idempotency_outcome_unknown"),
        10,
    );
    attempt(&conn, "b", "failed", "failed", Some("bad_output"), 10);
    attempt(&conn, "c", "skipped", "cancelled", None, 10);
    attempt(&conn, "d1", "retried", "failed", Some("bad_output"), 10);
    attempt(&conn, "d2", "retried", "complete", None, 20);
    attempt(&conn, "e", "judged", "failed", Some("bad_output"), 100);
    attempt(&conn, "f", "fresh", "queued", None, 10);
    run_runtime_migrations(&mut conn).unwrap();
    run_runtime_migrations(&mut conn).unwrap();
    for (version, sql) in prior {
        let receipt: (String, i64) = conn
            .query_row(
                "SELECT checksum,applied_at FROM memory_schema_migrations WHERE version=?1",
                [version],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            receipt,
            (format!("{:x}", Sha256::digest(sql.as_bytes())), 123)
        );
    }
    let held = |id| hold(&conn, id);
    assert_eq!(
        held("unknown"),
        Some(("failed".into(), "idempotency_outcome_unknown".into()))
    );
    assert_eq!(held("failed"), Some(("failed".into(), "bad_output".into())));
    assert_eq!(held("skipped"), Some(("skipped".into(), String::new())));
    assert_eq!(
        held("retried"),
        None,
        "a newer completion supersedes the failure"
    );
    assert_eq!(
        held("judged"),
        None,
        "a chat judged after the failure is not held"
    );
    assert_eq!(held("fresh"), None, "unfinished work is not a decision");
}

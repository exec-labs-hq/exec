//! Account ownership must be applied before the fair cleanup page limit.

use super::tests::fixture;
use super::*;
use crate::store::loops::pause_fixtures::NOW;

fn copy(db: &Connection, table: &str, key: &str, source: &str, overrides: &[(&str, &str)]) {
    let mut fields = db.prepare(&format!("PRAGMA table_info({table})")).unwrap();
    let columns: Vec<String> = fields
        .query_map([], |r| r.get(1))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    let expressions: Vec<String> = columns
        .iter()
        .map(|column| {
            overrides
                .iter()
                .find(|(name, _)| *name == column)
                .map(|(_, value)| format!("'{value}'"))
                .unwrap_or_else(|| column.clone())
        })
        .collect();
    db.execute(
        &format!(
            "INSERT INTO {table}({}) SELECT {} FROM {table} WHERE {key}=?1",
            columns.join(","),
            expressions.join(",")
        ),
        [source],
    )
    .unwrap_or_else(|e| panic!("copy {table}: {e}"));
}

#[test]
fn owner_is_applied_before_candidate_page_limit() {
    let store = fixture(&["archive-achieved:true"]);
    let db = store.lock_connection().unwrap();
    db.execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('other','o@example.test',1,1);",
    )
    .unwrap();
    copy(
        &db,
        "repositories",
        "id",
        "repo-1",
        &[("id", "other-repo"), ("user_id", "other")],
    );
    copy(
        &db,
        "loops",
        "id",
        "loop-1",
        &[
            ("id", "other-loop"),
            ("user_id", "other"),
            ("repository_id", "other-repo"),
        ],
    );
    copy(
        &db,
        "threads",
        "id",
        "thread-1",
        &[
            ("id", "other-thread"),
            ("user_id", "other"),
            ("repository_id", "other-repo"),
        ],
    );
    copy(
        &db,
        "conversations",
        "id",
        "conv-1",
        &[
            ("id", "other-conv"),
            ("user_id", "other"),
            ("thread_id", "other-thread"),
        ],
    );
    copy(
        &db,
        "runs",
        "id",
        "run-1",
        &[
            ("id", "other-run"),
            ("loop_id", "other-loop"),
            ("user_id", "other"),
            ("repository_id", "other-repo"),
            ("thread_id", "other-thread"),
            ("parent_conversation_id", "other-conv"),
            ("ended_at_ms", "1"),
        ],
    );
    copy(
        &db,
        "agent_start_requests",
        "idempotency_key",
        "k",
        &[
            ("idempotency_key", "other-request"),
            ("user_id", "other"),
            ("repository_id", "other-repo"),
            ("thread_id", "other-thread"),
            ("conversation_id", "other-conv"),
        ],
    );
    drop(db);
    let rows = store
        .achieved_archive_candidates("user-1", NOW + 1, 1)
        .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(
        rows[0].user_id, "user-1",
        "older inactive-account work must never occupy this account's bounded page"
    );
}

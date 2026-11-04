//! User navigation is additive and cannot infer intent from old activity.

use super::v66_tests::connection_through;
use super::*;

const LEGACY: &str = "
INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);
INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
 VALUES('repo','u','Exec','local','/tmp/exec','main',1,1);
INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
 VALUES('a','repo','u','Selected earlier',4,1,3,'a','/tmp/a'),
       ('b','repo','u','Background activity',99,1,99,'b','/tmp/b');
INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
 VALUES('conversation','a','u','Keep this chat','codex',2,3);
INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
 VALUES('loop','u','','repo','loop','Loop','Work',1,1);
INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
 thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,
 report_timestamp_ms,created_at_ms,updated_at_ms)
 VALUES('run','loop',1,'u','','repo',1,'schedule','a','conversation','running','brief',60,1,1,1);
";

fn rows(connection: &Connection, table: &str) -> Vec<Vec<rusqlite::types::Value>> {
    let mut statement = connection
        .prepare(&format!("SELECT * FROM {table} ORDER BY id"))
        .unwrap();
    let columns = statement.column_count();
    statement
        .query_map([], |row| (0..columns).map(|index| row.get(index)).collect())
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

#[test]
fn repository_user_navigation_v72_preserves_legacy_history_and_leaves_pointer_unset() {
    let connection = connection_through(71);
    connection.execute_batch(LEGACY).unwrap();
    let tables = ["repositories", "threads", "conversations", "loops", "runs"];
    let before: Vec<_> = tables
        .iter()
        .map(|table| rows(&connection, table))
        .collect();
    assert_eq!(run_through(&connection, 72).unwrap(), [72]);
    let pointers: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM repository_user_navigation",
            [],
            |row| row.get(0),
        )
        .expect("the additive migration provides user navigation");
    assert_eq!(
        pointers, 0,
        "activity timestamps cannot prove user selection"
    );
    for (table, expected) in tables.into_iter().zip(before) {
        assert_eq!(
            rows(&connection, table),
            expected,
            "legacy {table} must remain unchanged"
        );
    }
    let violations: i64 = connection
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(violations, 0);
}

#[test]
fn repository_user_navigation_v72_enforces_one_owned_active_target_per_account_and_project() {
    let connection = connection_through(72);
    connection.execute_batch(LEGACY).unwrap();
    connection.execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('other','o@example.test',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
          VALUES('task',NULL,'u','Personal',1,1,1,'','/tmp/task','task');"
    ).unwrap();
    let insert = |user: &str, thread: &str, time: i64, revision: i64| {
        connection.execute(
            "INSERT INTO repository_user_navigation VALUES(?1,'repo',?2,?3,?4)",
            params![user, thread, time, revision],
        )
    };
    assert!(insert("other", "a", 1, 1).is_err());
    assert!(insert("u", "task", 1, 1).is_err());
    assert!(insert("u", "a", -1, 1).is_err());
    assert!(insert("u", "a", 1, 0).is_err());
    insert("u", "a", 1, 1).unwrap();
    assert!(insert("u", "b", 2, 2).is_err(), "composite primary key");
    assert!(connection
        .execute("UPDATE repository_user_navigation SET user_id='other'", [],)
        .is_err());
    connection
        .execute("UPDATE threads SET state='archived' WHERE id='b'", [])
        .unwrap();
    assert!(connection
        .execute(
            "UPDATE repository_user_navigation SET last_user_thread_id='b'",
            [],
        )
        .is_err());
}

#[test]
fn repository_user_navigation_v72_fingerprint_matches_the_frozen_registry() {
    assert_eq!(
        fingerprint(super::super::migration_sql::v72::SQL),
        "694c7ef1d9d27867"
    );
}

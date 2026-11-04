//! Request metadata leaves all existing chat history and navigation unchanged.
use super::v66_tests::connection_through;
use super::*;

#[test]
fn creation_request_v73_upgrade_preserves_legacy_chat_and_navigation() {
    let connection = connection_through(72);
    connection.execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
          VALUES('repo','u','Exec','local','/tmp/exec','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
          VALUES('thread','repo','u','Existing workspace',99,1,9,'main','/tmp/exec');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
          VALUES('chat','thread','u','Existing chat','codex',2,9);
         INSERT INTO repository_user_navigation VALUES('u','repo','thread',1000,7);"
    ).unwrap();
    run(&connection).unwrap();
    let columns: i64 = connection.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('conversations') WHERE name='creation_request_hash'", [], |row| row.get(0),
    ).unwrap();
    assert_eq!(
        columns, 1,
        "the additive creation digest is available to every project chat"
    );
    let chat: (String, String, i64, Option<String>) = connection
        .query_row(
            "SELECT id,title,updated_at,creation_request_hash FROM conversations WHERE id='chat'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(chat, ("chat".into(), "Existing chat".into(), 9, None));
    let navigation: (String, i64, i64) = connection
        .query_row(
            "SELECT last_user_thread_id,selected_at_ms,revision FROM repository_user_navigation",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(navigation, ("thread".into(), 1000, 7));
    let requests: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM worktree_creation_requests",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(requests, 0);
    let active: i64 = connection
        .query_row(
            "SELECT last_active FROM threads WHERE id='thread'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(active, 99);
    for invalid in [
        String::new(),
        "a".repeat(63),
        "A".repeat(64),
        "g".repeat(64),
    ] {
        assert!(connection
            .execute(
                "UPDATE conversations SET creation_request_hash=?1 WHERE id='chat'",
                [invalid]
            )
            .is_err());
    }
    connection
        .execute(
            "UPDATE conversations SET creation_request_hash=?1 WHERE id='chat'",
            ["a".repeat(64)],
        )
        .unwrap();
}

#[test]
fn creation_request_v73_fingerprint_matches_the_frozen_registry() {
    assert_eq!(
        fingerprint(super::super::migration_sql::v73::SQL),
        "622f67029eacd58e"
    );
}

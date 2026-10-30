//! Upgrade turns Swarm off for every chat that already exists.

use super::v66_tests::connection_through;
use super::*;

#[test]
fn v68_leaves_every_existing_chat_with_swarm_off_and_accepts_only_a_flag() {
    let connection = connection_through(67);
    connection.execute_batch("
        INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);
        INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
          VALUES('repo','u','Exec','local','/tmp/exec','main',1,1);
        INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
          VALUES('thread','repo','u','Chat',1,1,1,'main','/tmp/exec');
        INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
          VALUES('conv','thread','u','Chat','codex',1,1);
    ").unwrap();
    assert_eq!(run_through(&connection, 68).unwrap(), [68]);
    let swarm: i64 = connection
        .query_row(
            "SELECT swarm_enabled FROM conversations WHERE id='conv'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(swarm, 0);
    assert!(connection
        .execute(
            "UPDATE conversations SET swarm_enabled = 2 WHERE id='conv'",
            []
        )
        .is_err());
}

#[test]
fn v68_fingerprint_matches_the_frozen_registry() {
    assert_eq!(
        fingerprint(super::super::migration_sql::v68::SQL),
        "57bb0d947e7996d0"
    );
}

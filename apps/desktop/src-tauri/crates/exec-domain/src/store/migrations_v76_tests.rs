//! V76 adds one derived index so "my most recent chats" costs the same at ten chats or ten years of them.
use super::v66_tests::connection_through;
use super::*;

const NEWEST_CHATS: &str = "SELECT c.id FROM conversations AS c \
    WHERE c.user_id = 'u' AND c.deleted_at IS NULL AND c.archived_at IS NULL \
    ORDER BY c.updated_at DESC LIMIT 40";

fn plan(connection: &Connection, sql: &str) -> String {
    connection
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .unwrap()
        .query_map([], |row| row.get::<_, String>(3))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap()
        .join(" | ")
}

// Wrong outcome: without the index SQLite reads every chat the person has ever had and sorts them, so the
// voice's "what am I working on" gets slower as history grows.
#[test]
fn v76_reads_the_newest_chats_straight_from_an_index_without_sorting() {
    let connection = connection_through(75);
    assert!(
        plan(&connection, NEWEST_CHATS).contains("TEMP B-TREE"),
        "the query needs the index this migration adds"
    );
    assert_eq!(run_through(&connection, 76).unwrap(), [76]);

    let after = plan(&connection, NEWEST_CHATS);
    assert!(after.contains("conversations_user_recent_idx"), "{after}");
    assert!(!after.contains("TEMP B-TREE"), "{after}");
}

// Wrong outcome: an index migration that changes or drops rows. This one only adds a lookup structure.
#[test]
fn v76_keeps_every_chat_and_can_be_applied_to_a_populated_database() {
    let connection = connection_through(75);
    connection
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo','u','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread','repo','u','Chat',1,1,1,'main','/tmp/exec');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
               VALUES('a','thread','u','A','codex',1,5),('b','thread','u','B','codex',1,9);",
        )
        .unwrap();
    assert_eq!(run_through(&connection, 76).unwrap(), [76]);

    let newest: Vec<String> = connection
        .prepare(NEWEST_CHATS)
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(newest, ["b", "a"]);
}

use super::*;
use crate::store::orchestration::{Audience, ControlRunRequest};

const NOW: i64 = 1_700_000_000_000;

fn store_with_chat() -> Store {
    let store = Store::open_in_memory().expect("in-memory store");
    store
        .lock_connection()
        .expect("store connection")
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','person@example.com',1,1),('user-2','other@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/exec-root','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','Control',1,1,1,'main','/tmp/exec-root');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('chat-1','thread-1','user-1','Chat','codex','generated',1,1);",
        )
        .expect("fixture rows");
    store
}

fn audience_of_chat(store: &Store) -> Audience {
    let root = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "chat-1",
            objective: "Chat",
            now_ms: NOW,
        })
        .expect("control root");
    store
        .orchestration_run_audience(&root.run_id)
        .expect("audience")
}

#[test]
fn a_chat_starts_with_swarm_off_and_the_switch_flips_both_ways() {
    let store = store_with_chat();
    assert!(!store
        .conversation_swarm_enabled("user-1", "chat-1")
        .unwrap());
    assert!(store
        .set_conversation_swarm_enabled("user-1", "chat-1", true)
        .unwrap());
    assert!(store
        .conversation_swarm_enabled("user-1", "chat-1")
        .unwrap());
    assert!(store
        .set_conversation_swarm_enabled("user-1", "chat-1", false)
        .unwrap());
    assert!(!store
        .conversation_swarm_enabled("user-1", "chat-1")
        .unwrap());
}

#[test]
fn nobody_can_switch_or_read_another_persons_chat() {
    let store = store_with_chat();
    assert!(!store
        .set_conversation_swarm_enabled("user-2", "chat-1", true)
        .unwrap());
    assert!(!store
        .conversation_swarm_enabled("user-1", "chat-1")
        .unwrap());
    assert!(!store
        .set_conversation_swarm_enabled("user-1", "missing", true)
        .unwrap());
}

#[test]
fn the_switch_does_not_count_as_activity_in_the_sidebar() {
    let store = store_with_chat();
    store
        .set_conversation_swarm_enabled("user-1", "chat-1", true)
        .unwrap();
    let updated: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT updated_at FROM conversations WHERE id='chat-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(updated, 1);
}

#[test]
fn a_chats_run_follows_its_switch_on_every_read() {
    let store = store_with_chat();
    assert!(audience_of_chat(&store).swarm_off);
    store
        .set_conversation_swarm_enabled("user-1", "chat-1", true)
        .unwrap();
    let run = store.orchestration_audience("chat-1").expect("audience");
    assert!(!run.swarm_off);
    store
        .set_conversation_swarm_enabled("user-1", "chat-1", false)
        .unwrap();
    assert!(store.orchestration_audience("chat-1").unwrap().swarm_off);
}

#[test]
fn a_scheduled_run_is_not_held_back_by_a_switch_it_never_had() {
    let store = store_with_chat();
    let connection = store.lock_connection().unwrap();
    connection
        .execute_batch(
            "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('loop-chat','thread-1','user-1','Loop','codex','generated',1,1);
             INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
               VALUES('loop','user-1','','repo-1','loop','Loop','Work',1,1);
             INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                              thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,
                              report_timestamp_ms,created_at_ms,updated_at_ms)
               VALUES('loop-run','loop',1,'user-1','','repo-1',1,'schedule','thread-1','loop-chat','running','b',60,1,1,1);",
        )
        .unwrap();
    drop(connection);
    assert!(
        !store
            .orchestration_run_audience("loop-run")
            .unwrap()
            .swarm_off
    );
}

#[test]
fn a_chat_run_is_pinned_to_one_organization_the_first_time_it_is_stamped() {
    let store = store_with_chat();
    let audience = audience_of_chat(&store);
    assert_eq!(audience.organization_id, "");
    store
        .orchestration_stamp_run_organization(&audience.run_id, "org-a")
        .unwrap();
    store
        .orchestration_stamp_run_organization(&audience.run_id, "org-b")
        .unwrap();
    let again = store.orchestration_run_audience(&audience.run_id).unwrap();
    assert_eq!(again.organization_id, "org-a");
}

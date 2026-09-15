//! Explicit test fixtures for adapters that exercise the portable store.
//!
//! Kept behind the `test-support` feature so normal desktop and daemon builds
//! expose only persistent-store construction.

use super::{PublicUser, Store};

pub fn user() -> PublicUser {
    PublicUser {
        id: "user-1".into(),
        email: "dev@example.com".into(),
        email_verified: true,
        display_name: "Dev".into(),
        given_name: "D".into(),
        family_name: "Ev".into(),
        avatar_url: String::new(),
    }
}

/// A store with one user and one Harness Host conversation.
///
/// Shell tests use this rather than modifying SQLite directly, so foreign-key
/// relationships remain exercised across the domain boundary.
pub fn store_with_conversation() -> Store {
    let store = Store::open_in_memory().expect("in-memory store");
    store.upsert_user(&user()).expect("fixture user");
    let connection = store.lock_connection().expect("fixture connection");
    connection
        .execute_batch(
            "\
             INSERT INTO repositories(id,user_id,name,origin,created_at,updated_at,path,base_branch)
             VALUES('repository-1','user-1','exec','local',1,1,'/tmp/exec','main');
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
             VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'thread-1','/tmp/thread-1');
             INSERT INTO conversations(
               id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at
             ) VALUES(
               'conversation-1','thread-1','user-1','Conversation','codex','generated','ready',1,1
             );",
        )
        .expect("fixture rows");
    drop(connection);
    store
}

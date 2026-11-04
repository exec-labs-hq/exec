use crate::store::Store;

#[test]
fn task_pages_identify_personal_chats_without_reinterpreting_legacy_history() {
    let store = Store::open_in_memory().unwrap();
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','p@example.test',1,1);
         INSERT INTO threads(id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
           VALUES('scope','u','Tasks',1,1,1,'','/tmp/tasks','task');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at,purpose)
           VALUES('personal','scope','u','Personal','pi','generated',1,2,'personal'),
                 ('legacy','scope','u','Legacy','pi','generated',1,1,NULL);"
    ).unwrap();
    let page = serde_json::to_value(store.tasks_page("u", "scope", None, 50).unwrap()).unwrap();
    assert_eq!(page["tasks"][0]["purpose"], "personal");
    assert!(page["tasks"][1].get("purpose").is_none());
}

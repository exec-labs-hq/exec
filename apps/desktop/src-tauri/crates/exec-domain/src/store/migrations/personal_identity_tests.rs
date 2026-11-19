use super::*;

#[test]
fn personal_identity_upgrade_keeps_project_legacy_personal_history_and_bindings() {
    let db = Connection::open_in_memory().unwrap();
    db.pragma_update(None, "foreign_keys", "ON").unwrap();
    run_through(&db, 76).unwrap();
    db.execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repo','u','Project','local','/tmp/repo','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
           VALUES('project','repo','u','Project',1,1,1,'main','/tmp/repo','repository'),
                 ('personal',NULL,'u','Personal',1,1,1,'','/managed/personal','task');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,selected_model_id,created_at,updated_at,purpose)
           VALUES('project-chat','project','u','Project chat','codex','gpt',1,1,NULL),
                 ('legacy-chat','personal','u','Earlier task','pi','opus',2,2,NULL),
                 ('bot','personal','u','Personal bot','codex','gpt',3,3,'personal');
         INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,content_origin,text_content,created_at)
           VALUES('message','bot','u',1,'user','user_message','human_provided','Keep this history',4);"
    ).unwrap();
    let before: Vec<(String, String, String, Option<String>, i64)> = db
        .prepare("SELECT id,title,harness_id,selected_model_id,entity_version FROM conversations ORDER BY id").unwrap()
        .query_map([], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?)))
        .unwrap().collect::<Result<_,_>>().unwrap();
    assert_eq!(run(&db).unwrap(), [77, 78, 79]);
    let after: Vec<(String, String, String, Option<String>, i64)> = db
        .prepare("SELECT id,title,harness_id,selected_model_id,entity_version FROM conversations ORDER BY id").unwrap()
        .query_map([], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?)))
        .unwrap().collect::<Result<_,_>>().unwrap();
    assert_eq!(before, after);
    assert_eq!(
        db.query_row(
            "SELECT text_content FROM conversation_items WHERE id='message'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "Keep this history"
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM conversations WHERE bot_appearance IS NULL",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        3
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        0
    );
    assert!(run(&db).unwrap().is_empty());
    assert_eq!(db.query_row(
        "SELECT count(*) FROM conversations WHERE bot_description='' AND bot_creation_hash IS NULL",
        [], |row| row.get::<_, i64>(0)).unwrap(), 3);
    for id in ["project-chat", "legacy-chat"] {
        assert!(db
            .execute(
                "UPDATE conversations SET bot_appearance='teal' WHERE id=?1",
                [id]
            )
            .is_err());
        assert!(db
            .execute(
                "UPDATE conversations SET bot_description='Instructions' WHERE id=?1",
                [id]
            )
            .is_err());
        assert!(db
            .execute(
                "UPDATE conversations SET bot_creation_hash=?1 WHERE id=?2",
                ["a".repeat(64).as_str(), id]
            )
            .is_err());
    }
    db.execute(
        "UPDATE conversations SET bot_appearance='teal' WHERE id='bot'",
        [],
    )
    .unwrap();
    db.execute(
        "UPDATE conversations SET bot_description=?1 WHERE id='bot'",
        ["🎨".repeat(4000)],
    )
    .unwrap();
    assert!(db
        .execute(
            "UPDATE conversations SET bot_description=?1 WHERE id='bot'",
            ["x".repeat(4001)]
        )
        .is_err());
}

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
    assert_eq!(
        run(&db).unwrap(),
        (77..=latest_version()).collect::<Vec<_>>()
    );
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

#[test]
fn retiring_the_shared_scope_preserves_bot_workers_and_projects() {
    let db = Connection::open_in_memory().unwrap();
    db.pragma_update(None, "foreign_keys", "ON").unwrap();
    run_through(&db, 79).unwrap();
    db.execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repo','u','Project','local','/tmp/repo','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
           VALUES('project','repo','u','Project',1,1,1,'main','/tmp/repo','repository'),
                 ('shared',NULL,'u','Tasks',1,1,1,'','/managed/shared','task'),
                 ('bot',NULL,'u','Bot',1,1,1,'','/managed/bot','task');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,selected_model_id,created_at,updated_at,purpose)
           VALUES('project-chat','project','u','Project chat','codex','gpt',1,1,NULL),
                 ('plain','shared','u','Earlier task','pi','opus',2,2,NULL),
                 ('bot-chat','bot','u','Bot','codex','gpt',3,3,'personal'),
                 ('plain-in-bot','bot','u','Stray','codex','gpt',4,4,NULL),
                 ('worker-chat','bot','u','Worker','codex','gpt',5,5,NULL);
         INSERT INTO runs(id,user_id,organization_id,attempt_no,trigger,thread_id,parent_conversation_id,
                          phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms)
           VALUES('run','u','',1,'chat','bot','bot-chat','running','Investigate',3600,1,1,1);
         INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,
                                           title,task,state,current_generation,created_at_ms,updated_at_ms,
                                           parent_worker_id,role,name,path)
           VALUES('root','run','orchestrator','Orchestrator',0,'read_only',
                  'Bot','Coordinate','active',1,1,1,NULL,'orchestrator','root','/root'),
                 ('worker','run','investigator','Investigator',0,'read_only',
                  'Worker','Investigate','active',1,1,1,'root','worker','worker','/root/worker');
         INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,
                                                   harness_id,child_conversation_id,state,may_have_mutated,started_at_ms)
           VALUES('worker',1,0,'managed','codex','worker-chat','running',0,1);
         INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,content_origin,text_content,created_at)
           VALUES('worker-message','worker-chat','u',1,'user','user_message','human_provided','Investigate this',5);",
    )
    .unwrap();
    assert_eq!(
        run(&db).unwrap(),
        (80..=latest_version()).collect::<Vec<_>>()
    );
    let live = |table: &str| -> Vec<String> {
        db.prepare(&format!(
            "SELECT id FROM {table} WHERE deleted_at IS NULL ORDER BY id"
        ))
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
    };
    assert_eq!(live("threads"), ["bot", "project"]);
    assert_eq!(
        live("conversations"),
        ["bot-chat", "project-chat", "worker-chat"]
    );
    let history: (String, String) = db
        .query_row(
            "SELECT item.text_content, attempt.state
             FROM conversation_items AS item
             JOIN conversations AS chat ON chat.id=item.conversation_id
             JOIN orchestration_worker_attempts AS attempt ON attempt.child_conversation_id=chat.id
             WHERE item.id='worker-message' AND chat.deleted_at IS NULL",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(history, ("Investigate this".into(), "running".into()));

    let before_reapply = db.total_changes();
    db.execute_batch(super::super::migration_sql::v80::SQL)
        .unwrap();
    assert_eq!(db.total_changes(), before_reapply);
}

#[test]
fn task_cleanup_after_upgrade_keeps_active_and_archived_bots_but_sweeps_deleted_bots() {
    use crate::store::Store;
    use crate::tasks::TaskService;

    let temp = tempfile::tempdir().unwrap();
    let scopes = temp.path().join("scopes");
    let tasks = TaskService::new(scopes.clone()).unwrap();
    let database = temp.path().join("upgrade.sqlite");
    let db = Connection::open(&database).unwrap();
    db.pragma_update(None, "foreign_keys", "ON").unwrap();
    run_through(&db, 79).unwrap();
    db.execute(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1)",
        [],
    )
    .unwrap();
    for (id, archived, deleted) in [
        ("active", None, None),
        ("archived", Some(2), None),
        ("deleted", None, Some(2)),
    ] {
        let folder = scopes.join(id);
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("history.txt"), id).unwrap();
        db.execute(
            "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
             VALUES(?1,NULL,'u',?1,1,1,1,'',?2,'task')",
            params![id, folder.canonicalize().unwrap().to_str().unwrap()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at,purpose,archived_at,deleted_at)
             VALUES(?1,?1,'u',?1,'codex',1,1,'personal',?2,?3)",
            params![id, archived, deleted],
        )
        .unwrap();
    }
    drop(db);

    let store = Store::open_after_preflight(&database).unwrap();
    tasks.reconcile_orphans(&store).unwrap();
    for id in ["active", "archived"] {
        assert_eq!(
            std::fs::read_to_string(scopes.join(id).join("history.txt")).unwrap(),
            id
        );
        assert!(store.thread("u", id).unwrap().is_some());
    }
    assert!(store.thread("u", "deleted").unwrap().is_none());
    assert!(!scopes.join("deleted").exists());
}

#[test]
#[should_panic(expected = "contiguous and ascending")]
fn a_malformed_migration_list_fails_loudly() {
    let broken = [Migration {
        version: 2,
        sql: "",
        suspends_foreign_keys: false,
    }];
    for (index, migration) in broken.iter().enumerate() {
        assert_eq!(
            migration.version,
            index as i64 + 1,
            "migration list must be contiguous and ascending from 1"
        );
    }
}

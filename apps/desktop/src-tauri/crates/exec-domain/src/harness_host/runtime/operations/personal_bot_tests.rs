use super::*;

struct Fixture {
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    _root: tempfile::TempDir,
}
fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    let store = Arc::new(Store::open_in_memory().unwrap());
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.com',1,1),('other','o@example.com',1,1)"
    ).unwrap();
    let tasks = Arc::new(TaskService::new(root.path().join("work_scopes")).unwrap());
    let runtime = Arc::new(HarnessHostRuntime::new(
        store,
        root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    Fixture {
        runtime,
        tasks,
        _root: root,
    }
}
fn request(id: &str) -> PersonalBotCreate {
    PersonalBotCreate {
        conversation_id: id.into(),
        harness_id: "codex".into(),
        model_id: Some("selected-model".into()),
        title: "Research".into(),
        description: "Cite primary sources.".into(),
        appearance: "mint".into(),
    }
}

#[tokio::test]
async fn setup_without_a_project_persists_one_idle_bot_and_never_boots_a_coding_agent() {
    let f = fixture();
    let id = Uuid::new_v4().to_string();
    let first = create(f.runtime.clone(), f.tasks.clone(), "u".into(), request(&id))
        .await
        .unwrap();
    assert!(first.ok);
    let identity = first.identity.unwrap();
    assert_eq!(identity.title, "Research");
    assert_eq!(identity.description, "Cite primary sources.");
    assert_eq!(identity.scope_id, id);
    let resources = f
        .tasks
        .list_personal_resources(&f.runtime.store, "u", &identity.scope_id, 0, None, 10)
        .unwrap();
    assert_eq!(resources.thread_id, id);
    assert!(resources.resources.is_empty());
    assert!(resources.next_cursor.is_none());
    let foreign =
        f.tasks
            .list_personal_resources(&f.runtime.store, "other", &identity.scope_id, 0, None, 10);
    assert!(foreign.is_err());
    let binding = f
        .runtime
        .store
        .active_conversation_binding("u", &id)
        .unwrap()
        .unwrap();
    assert_eq!(binding.state, "idle");
    assert!(binding.native_session_id.is_none());
    assert!(binding.adapter_version.is_none());
    assert!(f.runtime.current_session_ids("u").unwrap().is_empty());
    let replay = create(f.runtime.clone(), f.tasks.clone(), "u".into(), request(&id))
        .await
        .unwrap();
    assert_eq!(replay.identity.unwrap(), identity);
    let count: i64 = f
        .runtime
        .store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM conversations", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn setup_retry_keeps_later_edits_and_conflicting_reuse_cannot_change_the_bot() {
    let f = fixture();
    let id = Uuid::new_v4().to_string();
    create(f.runtime.clone(), f.tasks.clone(), "u".into(), request(&id))
        .await
        .unwrap();
    let patch =
        serde_json::from_value(serde_json::json!({"description":"Later user edit"})).unwrap();
    f.runtime
        .store
        .update_personal_identity("u", &id, patch)
        .unwrap();
    let replay = create(f.runtime.clone(), f.tasks.clone(), "u".into(), request(&id))
        .await
        .unwrap();
    assert_eq!(replay.identity.unwrap().description, "Later user edit");
    let mut changed = request(&id);
    changed.title = "Different bot".into();
    assert!(
        !create(f.runtime.clone(), f.tasks.clone(), "u".into(), changed)
            .await
            .unwrap()
            .ok
    );
    assert!(
        !create(
            f.runtime.clone(),
            f.tasks.clone(),
            "other".into(),
            request(&id)
        )
        .await
        .unwrap()
        .ok
    );
    assert_eq!(
        f.runtime.store.personal_identity("u", &id).unwrap().title,
        "Research"
    );
}

#[tokio::test]
async fn invalid_setup_does_not_allocate_a_task_folder_or_conversation() {
    let f = fixture();
    let id = Uuid::new_v4().to_string();
    let mut invalid = request(&id);
    invalid.description = "x".repeat(4001);
    let result = create(f.runtime.clone(), f.tasks.clone(), "u".into(), invalid)
        .await
        .unwrap();
    assert_eq!(result.code, Some(PersonalIdentityError::InvalidInput));
    assert!(!f._root.path().join("work_scopes").join(&id).exists());
    assert!(f
        .runtime
        .store
        .conversation_binding("u", &id)
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn personal_bot_resources_never_expose_agents_or_claude_instruction_files() {
    let f = fixture();
    let id = Uuid::new_v4().to_string();
    let created = create(f.runtime.clone(), f.tasks.clone(), "u".into(), request(&id))
        .await
        .unwrap();
    let scope_id = created.identity.unwrap().scope_id;
    let scope_dir = f._root.path().join("work_scopes").join(&scope_id);
    std::fs::write(scope_dir.join("AGENTS.md"), "# Agent rules\n").unwrap();
    std::fs::write(scope_dir.join("CLAUDE.md"), "@AGENTS.md\n").unwrap();
    let resources = f
        .tasks
        .list_personal_resources(&f.runtime.store, "u", &scope_id, 0, None, 10)
        .unwrap();
    assert!(resources.resources.is_empty());

    std::fs::write(scope_dir.join("summary.md"), "Deliverable\n").unwrap();
    let listed = f
        .tasks
        .list_personal_resources(&f.runtime.store, "u", &scope_id, 0, None, 10)
        .unwrap();
    let titles: Vec<&str> = listed
        .resources
        .iter()
        .map(|item| item.title.as_str())
        .collect();
    assert_eq!(titles, vec!["summary.md"]);
}

#[test]
fn setup_payloads_cannot_supply_another_owner_or_unknown_fields() {
    let payload = serde_json::json!({"conversation_id":Uuid::new_v4().to_string(),"harness_id":"codex",
        "title":"Research","description":"","appearance":"mint","user_id":"other"});
    assert!(serde_json::from_value::<PersonalBotCreate>(payload).is_err());
}

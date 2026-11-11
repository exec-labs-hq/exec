use crate::store::{test_support::store_with_conversation, Store};

fn fixture() -> Store {
    let store = store_with_conversation();
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-2','two@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
          VALUES('foreign-repository','user-2','Foreign','local','/tmp/foreign','main',1,1);",
    ).unwrap();
    store
}

#[test]
fn nothing_is_stored_until_a_person_chooses() {
    let store = fixture();
    assert_eq!(
        store
            .repository_voice_agent("user-1", "repository-1")
            .unwrap(),
        None
    );
}

#[test]
fn a_choice_is_saved_replaced_and_cleared() {
    let store = fixture();
    let saved = store
        .set_repository_voice_agent("user-1", "repository-1", "codex", Some("gpt-5"), 10)
        .unwrap();
    assert_eq!(
        (saved.harness_id.as_str(), saved.model_id.as_deref()),
        ("codex", Some("gpt-5"))
    );
    let replaced = store
        .set_repository_voice_agent("user-1", "repository-1", "pi", None, 20)
        .unwrap();
    assert_eq!(
        (
            replaced.harness_id.as_str(),
            replaced.model_id.clone(),
            replaced.updated_at_ms
        ),
        ("pi", None, 20)
    );
    assert_eq!(
        store
            .repository_voice_agent("user-1", "repository-1")
            .unwrap(),
        Some(replaced)
    );
    store
        .clear_repository_voice_agent("user-1", "repository-1")
        .unwrap();
    assert_eq!(
        store
            .repository_voice_agent("user-1", "repository-1")
            .unwrap(),
        None
    );
}

#[test]
fn another_persons_project_is_never_written_or_read() {
    let store = fixture();
    let refused =
        store.set_repository_voice_agent("user-1", "foreign-repository", "codex", None, 1);
    assert_eq!(refused.unwrap_err(), "Project is unavailable.");
    store
        .set_repository_voice_agent("user-2", "foreign-repository", "codex", None, 1)
        .unwrap();
    assert_eq!(
        store
            .repository_voice_agent("user-1", "foreign-repository")
            .unwrap(),
        None
    );
    store
        .clear_repository_voice_agent("user-1", "foreign-repository")
        .unwrap();
    assert!(
        store
            .repository_voice_agent("user-2", "foreign-repository")
            .unwrap()
            .is_some(),
        "clearing is scoped to the caller"
    );
}

#[test]
fn a_malformed_agent_or_model_is_refused_before_it_is_stored() {
    let store = fixture();
    for (harness, model) in [
        ("", None),
        ("has space", None),
        ("codex", Some("")),
        ("codex", Some("a b")),
    ] {
        assert_eq!(
            store
                .set_repository_voice_agent("user-1", "repository-1", harness, model, 1)
                .unwrap_err(),
            "That agent choice is not valid.",
        );
    }
    assert_eq!(
        store
            .repository_voice_agent("user-1", "repository-1")
            .unwrap(),
        None
    );
}

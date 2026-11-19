use super::*;

#[test]
fn explicit_engine_continuation_keeps_the_bot_profile_without_rebinding_the_original() {
    let f = fixture();
    prepare(&f, "pi", None).unwrap();
    let patch = serde_json::from_value(serde_json::json!({
        "title":"Research", "description":"Compare primary evidence.", "appearance":"mint"
    }))
    .unwrap();
    f.store
        .update_personal_identity("user-1", CHAT, patch)
        .unwrap();
    let continuation = Uuid::new_v4().to_string();
    let next = prepare_personal_binding(
        &f.store,
        &f.tasks,
        "user-1",
        CHAT,
        "codex",
        Some("selected-model"),
        &continuation,
    )
    .unwrap();
    let identity = f.store.personal_identity("user-1", &continuation).unwrap();
    assert_eq!(identity.title, "Research");
    assert_eq!(identity.description, "Compare primary evidence.");
    assert_eq!(identity.appearance.preset, "mint");
    assert_eq!(next.harness_id, "codex");
    assert_eq!(
        f.store
            .personal_identity("user-1", CHAT)
            .unwrap()
            .harness_id,
        "pi"
    );
    let patch = serde_json::from_value(serde_json::json!({"description":"Later edit"})).unwrap();
    f.store
        .update_personal_identity("user-1", CHAT, patch)
        .unwrap();
    prepare_personal_binding(
        &f.store,
        &f.tasks,
        "user-1",
        CHAT,
        "codex",
        Some("selected-model"),
        &continuation,
    )
    .unwrap();
    assert_eq!(
        f.store
            .personal_identity("user-1", &continuation)
            .unwrap()
            .description,
        "Compare primary evidence.",
        "retry must keep the original continuation profile"
    );
}

#[test]
fn archived_personal_source_cannot_start_a_new_engine_continuation() {
    let f = fixture();
    prepare(&f, "pi", None).unwrap();
    f.store
        .lock_connection()
        .unwrap()
        .execute("UPDATE conversations SET archived_at=1 WHERE id=?1", [CHAT])
        .unwrap();
    assert!(prepare_personal_binding(
        &f.store,
        &f.tasks,
        "user-1",
        CHAT,
        "codex",
        None,
        &Uuid::new_v4().to_string()
    )
    .is_err());
}

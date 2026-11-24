use super::identity_fixture::{fixture, metadata, patch};
use super::*;

#[test]
fn personal_identity_default_is_stable_and_shared_with_navigation() {
    let store = fixture();
    let first = store.personal_identity("u", "alpha").unwrap();
    assert!(first.appearance.is_default);
    assert_eq!(first.scope_id, "thread-alpha");
    assert_eq!(first.harness_id, "codex");
    assert_eq!(first.model_id.as_deref(), Some("gpt"));
    assert_eq!(first, store.personal_identity("u", "alpha").unwrap());
    let page = store.tasks_page("u", None, 50).unwrap();
    let row = page
        .tasks
        .iter()
        .find(|row| row.conversation_id == "alpha")
        .unwrap();
    assert_eq!(row.appearance.as_ref(), Some(&first.appearance));
    // A pinned V1 hash guards against accidentally recolouring every existing bot.
    assert_eq!(first.appearance.preset, "blue");
    for (id, expected) in [
        ("bot-0", "blue"),
        ("bot-1", "teal"),
        ("bot-2", "coral"),
        ("bot-3", "slate"),
        ("bot-4", "mint"),
        ("bot-5", "amber"),
        ("bot-6", "rose"),
        ("bot-7", "violet"),
    ] {
        assert_eq!(
            super::appearance::effective_appearance(id, None).preset,
            expected
        );
    }
}

#[test]
fn presets_are_legacy_ids_or_a_known_shape_and_colour() {
    use super::appearance::valid_preset;
    for ok in ["mint", "pill-blue", "scoop-graphite", "octagon-teal"] {
        assert!(valid_preset(ok), "{ok}");
    }
    for bad in [
        "",
        "pill",
        "blue-pill",
        "pill-neon",
        "pill-blue-blue",
        "pill_blue",
        "-blue",
        "pill-",
        "Pill-blue",
    ] {
        assert!(!valid_preset(bad), "{bad}");
    }
}

#[test]
fn personal_identity_atomic_patch_retry_reset_and_appearance_only_semantics() {
    let store = fixture();
    let original = store.personal_identity("u", "alpha").unwrap();
    let before = metadata(&store, "alpha");
    let chosen = patch(Some("My research"), AppearancePatch::Set("mint".into()));
    let identity = store
        .update_personal_identity("u", "alpha", chosen.clone())
        .unwrap();
    assert_eq!(identity.title, "My research");
    assert_eq!(identity.appearance.preset, "mint");
    assert!(!identity.appearance.is_default);
    let after = metadata(&store, "alpha");
    assert_eq!(after, (before.0 + 1, before.1, "user".into()));
    assert_eq!(
        store
            .update_personal_identity("u", "alpha", chosen)
            .unwrap(),
        identity
    );
    assert_eq!(metadata(&store, "alpha"), after);
    store
        .update_personal_identity("u", "alpha", patch(None, AppearancePatch::Reset))
        .unwrap();
    assert_eq!(
        store.personal_identity("u", "alpha").unwrap().appearance,
        original.appearance
    );
    store
        .update_personal_identity(
            "u",
            "beta",
            patch(None, AppearancePatch::Set("teal".into())),
        )
        .unwrap();
    assert_eq!(metadata(&store, "beta").2, "generated");
    let version = metadata(&store, "beta");
    store
        .update_personal_identity("u", "beta", PersonalIdentityPatch::default())
        .unwrap();
    assert_eq!(metadata(&store, "beta"), version);
}

#[test]
fn appearance_change_with_an_unchanged_title_preserves_generated_title_ownership() {
    let store = fixture();
    let before = metadata(&store, "alpha");
    let saved = store
        .update_personal_identity(
            "u",
            "alpha",
            patch(Some("alpha"), AppearancePatch::Set("mint".into())),
        )
        .unwrap();
    assert_eq!(saved.title, "alpha");
    assert_eq!(saved.appearance.preset, "mint");
    assert_eq!(
        metadata(&store, "alpha"),
        (before.0 + 1, before.1, "generated".into())
    );
}

#[test]
fn personal_identity_invalid_and_foreign_patches_cannot_half_apply() {
    let store = fixture();
    let before = store.personal_identity("u", "alpha").unwrap();
    for bad in [
        patch(Some("Valid title"), AppearancePatch::Set("unknown".into())),
        patch(Some("\n"), AppearancePatch::Set("mint".into())),
        patch(Some(&"x".repeat(49)), AppearancePatch::Set("mint".into())),
    ] {
        assert_eq!(
            store.update_personal_identity("u", "alpha", bad),
            Err(PersonalIdentityError::InvalidInput)
        );
        assert_eq!(store.personal_identity("u", "alpha").unwrap(), before);
    }
    assert_eq!(
        store.personal_identity("other", "alpha"),
        Err(PersonalIdentityError::Unavailable)
    );
    assert_eq!(
        store.update_personal_identity(
            "other",
            "alpha",
            patch(Some("Foreign"), AppearancePatch::Unchanged)
        ),
        Err(PersonalIdentityError::Unavailable)
    );
    assert_eq!(
        store.personal_identity("u", &"x".repeat(129)),
        Err(PersonalIdentityError::InvalidInput)
    );
}

#[test]
fn personal_identity_archive_is_read_only_and_restore_keeps_custom_identity() {
    let store = fixture();
    let changed = store
        .update_personal_identity(
            "u",
            "alpha",
            patch(Some("Research"), AppearancePatch::Set("coral".into())),
        )
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET archived_at=10 WHERE id='alpha'",
            [],
        )
        .unwrap();
    assert_eq!(
        store.personal_identity("u", "alpha"),
        Err(PersonalIdentityError::ReadOnly)
    );
    let archived_view = store.personal_identity_result("u", "alpha");
    assert!(!archived_view.ok);
    assert_eq!(archived_view.code, Some(PersonalIdentityError::ReadOnly));
    assert_eq!(archived_view.identity.as_ref(), Some(&changed));
    let foreign_view = store.personal_identity_result("other", "alpha");
    assert!(!foreign_view.ok);
    assert_eq!(foreign_view.code, Some(PersonalIdentityError::Unavailable));
    assert!(foreign_view.identity.is_none());
    assert_eq!(
        store.update_personal_identity("u", "alpha", patch(Some("Lost"), AppearancePatch::Reset)),
        Err(PersonalIdentityError::ReadOnly)
    );
    assert!(store
        .personal_destination_page("u", Some("Research"), PersonalNameMatch::Exact, None, 10)
        .unwrap()
        .items
        .is_empty());
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET archived_at=NULL WHERE id='alpha'",
            [],
        )
        .unwrap();
    assert_eq!(store.personal_identity("u", "alpha").unwrap(), changed);
}

#[test]
fn personal_identity_schema_denies_legacy_null_purpose_and_unknown_reads_are_safe() {
    let store = fixture();
    let db = store.lock_connection().unwrap();
    db.execute("UPDATE conversations SET purpose=NULL WHERE id='beta'", [])
        .unwrap();
    assert!(db
        .execute(
            "UPDATE conversations SET bot_appearance='mint' WHERE id='beta'",
            []
        )
        .is_err());
    assert!(db
        .execute(
            "UPDATE conversations SET bot_appearance=?1 WHERE id='alpha'",
            ["x".repeat(33)]
        )
        .is_err());
    db.execute(
        "UPDATE conversations SET bot_appearance='future-preset' WHERE id='alpha'",
        [],
    )
    .unwrap();
    drop(db);
    assert_eq!(
        store.personal_identity("u", "beta"),
        Err(PersonalIdentityError::Unavailable)
    );
    let rows = store.tasks_page("u", None, 50).unwrap();
    assert!(rows
        .tasks
        .iter()
        .find(|row| row.conversation_id == "beta")
        .unwrap()
        .appearance
        .is_none());
    assert_eq!(
        store
            .personal_identity("u", "alpha")
            .unwrap()
            .appearance
            .preset,
        "slate"
    );
}

#[test]
fn user_named_bot_starting_with_attached_is_never_overwritten_by_placeholder_healer() {
    let store = fixture();
    let named = store
        .update_personal_identity(
            "u",
            "alpha",
            patch(
                Some("Attached receipts"),
                AppearancePatch::Set("coral".into()),
            ),
        )
        .unwrap();
    {
        let db = store.lock_connection().unwrap();
        db.execute(
            "INSERT INTO conversation_items \
             (id, conversation_id, user_id, sequence, source, kind, content_origin, text_content, created_at) \
             VALUES ('item-1', 'alpha', 'u', 1, 'user', 'user_message', 'human_provided', 'Find my Q3 invoices', 1)",
            [],
        )
        .unwrap();
        crate::store::conversations::heal_attached_placeholder_titles(&db).unwrap();
    }
    assert_eq!(
        store.personal_identity("u", "alpha").unwrap().title,
        named.title
    );
}

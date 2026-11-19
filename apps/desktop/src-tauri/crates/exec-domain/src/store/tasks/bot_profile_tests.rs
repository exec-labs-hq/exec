use super::identity_fixture::{fixture, metadata};
use super::*;

#[test]
fn descriptions_are_atomic_owned_and_survive_identity_reload() {
    let store = fixture();
    let patch = serde_json::from_value(serde_json::json!({
        "title": "Research", "description": "  Research carefully.\nCite evidence.  ", "appearance": "mint"
    })).expect("a bot description is part of the identity patch");
    let changed = store.update_personal_identity("u", "alpha", patch).unwrap();
    let value = serde_json::to_value(changed).unwrap();
    assert_eq!(value["description"], "Research carefully.\nCite evidence.");
    assert_eq!(value["title"], "Research");
    assert_eq!(metadata(&store, "alpha").2, "user");
    assert_eq!(
        serde_json::to_value(store.personal_identity("u", "alpha").unwrap()).unwrap(),
        value
    );

    let invalid =
        serde_json::from_value(serde_json::json!({"title":"Lost", "description":"x".repeat(4001)}))
            .unwrap();
    assert_eq!(
        store
            .update_personal_identity("u", "alpha", invalid)
            .unwrap_err(),
        PersonalIdentityError::InvalidInput
    );
    assert_eq!(
        store.personal_identity("u", "alpha").unwrap().title,
        "Research"
    );
    let denied = serde_json::from_value(serde_json::json!({"description":"No access"})).unwrap();
    assert!(store
        .update_personal_identity("other", "alpha", denied)
        .is_err());
}

#[test]
fn descriptions_preserve_omitted_clear_explicit_empty_and_bound_unicode() {
    let store = fixture();
    let apply = |value| {
        store
            .update_personal_identity("u", "alpha", serde_json::from_value(value).unwrap())
            .unwrap()
    };
    apply(serde_json::json!({"description":"🎨".repeat(4000)}));
    let unchanged = apply(serde_json::json!({"appearance":"mint"}));
    assert_eq!(
        serde_json::to_value(unchanged).unwrap()["description"],
        "🎨".repeat(4000)
    );
    let cleared = apply(serde_json::json!({"description":""}));
    assert_eq!(serde_json::to_value(cleared).unwrap()["description"], "");
    assert!(serde_json::from_value::<PersonalIdentityPatch>(
        serde_json::json!({"description":null})
    )
    .is_err());
    let control =
        serde_json::from_value(serde_json::json!({"description":"bad\u{0000}value"})).unwrap();
    assert_eq!(
        store
            .update_personal_identity("u", "alpha", control)
            .unwrap_err(),
        PersonalIdentityError::InvalidInput
    );
}

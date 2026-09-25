use super::*;
use crate::browser::profile::store::BrowserStore;

fn registry() -> BrowserStore {
    BrowserStore::in_memory_with(migrate)
}

fn profile(id: &str, name: &str, created_ms: i64) -> ProfileRecord {
    ProfileRecord {
        id: id.into(),
        name: name.into(),
        email: None,
        picture: None,
        chrome_folder: None,
        created_ms,
        synced_ms: None,
    }
}

fn default_profile() -> ProfileRecord {
    profile(DEFAULT_PROFILE_ID, DEFAULT_PROFILE_NAME, 0)
}

#[test]
fn a_new_registry_starts_on_the_default_profile_and_remembers_the_choice() {
    let store = registry();
    let first = store.with(|c| resolve_active(c, default_profile)).unwrap();
    assert_eq!(first, DEFAULT_PROFILE_ID);

    let id = new_profile_id();
    store.with(|c| insert(c, &profile(&id, "Work", 1))).unwrap();
    store.with(|c| set_active(c, &id)).unwrap();
    let adopted = store
        .with(|c| resolve_active(c, || panic!("an existing registry adopts nothing")))
        .unwrap();
    assert_eq!(adopted, id);
    let names: Vec<String> = store
        .with(|c| list(c))
        .unwrap()
        .into_iter()
        .map(|p| p.name)
        .collect();
    assert_eq!(names, ["Default", "Work"]);
}

#[test]
fn a_removed_active_profile_falls_back_to_the_oldest() {
    let store = registry();
    store.with(|c| resolve_active(c, default_profile)).unwrap();
    let id = new_profile_id();
    store.with(|c| insert(c, &profile(&id, "Work", 1))).unwrap();
    store.with(|c| set_active(c, &id)).unwrap();
    store.with(|c| mark_deleting(c, &id)).unwrap();

    assert_eq!(
        store.with(|c| resolve_active(c, default_profile)).unwrap(),
        DEFAULT_PROFILE_ID
    );
    assert_eq!(store.with(|c| deleting(c)).unwrap(), vec![id.clone()]);
    store.with(|c| remove(c, &id)).unwrap();
    assert!(store.with(|c| deleting(c)).unwrap().is_empty());
}

#[test]
fn the_browser_is_never_left_without_a_profile() {
    let store = registry();
    store.with(|c| resolve_active(c, default_profile)).unwrap();
    store
        .with(|c| mark_deleting(c, DEFAULT_PROFILE_ID))
        .unwrap();

    let active = store.with(|c| resolve_active(c, default_profile)).unwrap();

    assert_eq!(active, DEFAULT_PROFILE_ID);
    assert_eq!(store.with(|c| list(c)).unwrap().len(), 1);
    assert!(store.with(|c| deleting(c)).unwrap().is_empty());
}

#[test]
fn one_profile_per_chrome_folder_and_syncing_takes_its_identity() {
    let store = registry();
    store.with(|c| resolve_active(c, default_profile)).unwrap();
    let who = Identity {
        name: "Ada",
        email: Some("ada@example.com"),
        picture: None,
    };
    store
        .with(|c| record_sync(c, DEFAULT_PROFILE_ID, "Profile 1", &who, 5))
        .unwrap();

    let other = new_profile_id();
    store
        .with(|c| insert(c, &profile(&other, "Work", 1)))
        .unwrap();
    let taken = store.with(|c| record_sync(c, &other, "Profile 1", &who, 6));

    assert!(
        taken.is_err(),
        "a Chrome profile syncs into one profile only"
    );
    assert_eq!(
        store
            .with(|c| by_chrome_folder(c, "Profile 1"))
            .unwrap()
            .as_deref(),
        Some(DEFAULT_PROFILE_ID)
    );
    let synced = store.with(|c| get(c, DEFAULT_PROFILE_ID)).unwrap().unwrap();
    assert_eq!(
        (
            synced.name.as_str(),
            synced.email.as_deref(),
            synced.synced_ms
        ),
        ("Ada", Some("ada@example.com"), Some(5))
    );
    store.with(|c| clear_synced(c, DEFAULT_PROFILE_ID)).unwrap();
    let cleared = store.with(|c| get(c, DEFAULT_PROFILE_ID)).unwrap().unwrap();
    assert_eq!(
        (cleared.synced_ms, cleared.chrome_folder.as_deref()),
        (None, Some("Profile 1"))
    );
}

#[test]
fn only_ids_exec_mints_name_a_store() {
    let dir = Path::new("/data/browser");
    assert_eq!(
        store_path(dir, DEFAULT_PROFILE_ID).unwrap(),
        dir.join("browser.sqlite")
    );
    assert_eq!(
        data_store_id(DEFAULT_PROFILE_ID),
        Some(BROWSER_DATA_STORE_ID)
    );

    let id = new_profile_id();
    assert_eq!(
        store_path(dir, &id).unwrap(),
        dir.join("profiles").join(&id).join("browser.sqlite")
    );
    assert_eq!(
        data_store_id(&id).map(|bytes| uuid::Uuid::from_bytes(bytes).simple().to_string()),
        Some(id.clone())
    );

    for bad in [
        "../x",
        "",
        "a/b",
        &id.to_uppercase(),
        &uuid::Uuid::new_v4().to_string(),
    ] {
        assert!(store_path(dir, bad).is_none(), "{bad}");
    }
}

#[test]
fn new_profiles_get_the_first_free_number() {
    let taken = [
        profile("a", "Default", 0),
        profile("b", "Profile 2", 1),
        profile("c", "Profile 4", 2),
    ];
    assert_eq!(next_profile_name(&taken), "Profile 3");
    assert_eq!(next_profile_name(&[]), "Profile 2");
}

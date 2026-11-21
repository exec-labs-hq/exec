use super::*;
use crate::artifacts::files::Root;

fn session(artifact_id: &str) -> Arc<PageSession> {
    Arc::new(PageSession {
        read_only: false,
        artifact_id: artifact_id.into(),
        thread_id: "t".into(),
        worktree: std::env::temp_dir().canonicalize().unwrap(),
        roots: vec!["/w".into()],
        root: Root::Drafts,
        slug: "a".into(),
        version_id: None,
        entry: "index.html".into(),
    })
}

#[test]
fn origin_keys_are_stable_distinct_hosts() {
    let key = origin_key(&std::env::temp_dir().canonicalize().unwrap(), "art_1");
    assert_eq!(
        key,
        origin_key(&std::env::temp_dir().canonicalize().unwrap(), "art_1")
    );
    assert_ne!(
        key,
        origin_key(&std::env::temp_dir().canonicalize().unwrap(), "art_2")
    );
    assert_eq!(key.len(), 32);
    assert!(key.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
}

#[test]
fn copied_ids_in_different_worktrees_have_separate_storage_origins() {
    let pages = ArtifactPages::default();
    let first = session("art_shared");
    let mut second = (*first).clone();
    second.worktree = std::env::current_dir().unwrap();
    let (_, first_key) = pages.reserve(first, Viewer::Person).unwrap();
    let (_, second_key) = pages.reserve(Arc::new(second), Viewer::Person).unwrap();
    assert_ne!(first_key, second_key);
}

#[test]
fn a_page_keeps_one_artifact_and_person_pages_are_bounded() {
    let pages = ArtifactPages::default();
    let (label, key) = pages.reserve(session("art_1"), Viewer::Person).unwrap();
    assert_eq!(
        key,
        origin_key(&std::env::temp_dir().canonicalize().unwrap(), "art_1")
    );
    assert!(pages.show_view(&label, session("art_1")).is_ok());
    assert!(pages.show_view(&label, session("art_2")).is_err());
    for _ in 1..MAX_PERSON_PAGES {
        pages.reserve(session("art_1"), Viewer::Person).unwrap();
    }
    assert!(pages.reserve(session("art_1"), Viewer::Person).is_err());
    // Agent pages are bounded by the inspector instead, so they never take a tab's place.
    assert!(pages.reserve(session("art_1"), Viewer::Agent).is_ok());
    pages.forget(&label);
    assert!(pages.page(&label).is_none());
    assert!(pages.reserve(session("art_1"), Viewer::Person).is_ok());
}

#[test]
fn storage_scope_survives_publication_and_versions_but_refuses_another_project() {
    let pages = ArtifactPages::default();
    let original = session("art_shared");
    let (label, key) = pages.reserve(original.clone(), Viewer::Person).unwrap();
    let mut saved = (*original).clone();
    saved.root = Root::Saved;
    saved.slug = "published-name".into();
    saved.version_id = Some("v2".into());
    assert!(pages.show_view(&label, Arc::new(saved.clone())).is_ok());
    assert_eq!(pages.page(&label).unwrap().key, key);
    saved.worktree = std::env::current_dir().unwrap();
    assert!(pages.show_view(&label, Arc::new(saved)).is_err());
}

#[test]
fn destroying_a_popout_window_frees_its_person_page_slots_without_touching_console_pages() {
    let pages = ArtifactPages::default();
    let (console_page, _) = pages
        .reserve(session("art_console"), Viewer::Person)
        .unwrap();
    let mut popout_pages = Vec::new();
    for i in 1..MAX_PERSON_PAGES {
        let (label, _) = pages
            .reserve(session(&format!("art_{i}")), Viewer::Person)
            .unwrap();
        popout_pages.push(label);
    }
    assert!(pages
        .reserve(session("art_overflow"), Viewer::Person)
        .is_err());

    pages.forget_where(|label| popout_pages.iter().any(|popout| popout == label));

    assert!(pages.page(&console_page).is_some());
    assert!(pages
        .reserve(session("art_reopened"), Viewer::Person)
        .is_ok());
}

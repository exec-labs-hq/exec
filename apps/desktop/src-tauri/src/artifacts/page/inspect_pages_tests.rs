use super::*;
use crate::artifacts::files::Root;

fn session(root: Root, slug: &str) -> Arc<PageSession> {
    Arc::new(PageSession {
        read_only: false,
        artifact_id: "art_1".into(),
        thread_id: "thread".into(),
        worktree: std::env::temp_dir(),
        roots: vec![],
        root,
        slug: slug.into(),
        version_id: None,
        entry: "index.html".into(),
    })
}

#[test]
fn publication_refreshes_the_source_even_without_a_new_content_version() {
    let draft = session(Root::Drafts, "draft-name");
    let cached = Inspection {
        label: "agent-page".into(),
        revision: "live#1#index.html".into(),
        session: draft.clone(),
        used: Instant::now(),
    };
    assert!(!cached.needs_reload(&draft, "live#1#index.html", false));
    assert!(cached.needs_reload(
        &session(Root::Saved, "saved-name"),
        "live#1#index.html",
        false
    ));
}

#[test]
fn complete_inspections_and_cleanup_have_one_bounded_admission() {
    let state = Inspections::default();
    let first = state.try_enter().unwrap();
    assert!(
        state.try_enter().is_err(),
        "same-page operation must not navigate the active page"
    );
    assert!(
        state.try_enter().is_err(),
        "another artifact or reaper must not evict the active page"
    );
    drop(first);
    assert!(state.try_enter().is_ok());
}

#[test]
fn failed_operations_and_panics_release_inspection_admission() {
    let state = Inspections::default();
    let failed = || -> Result<(), ()> {
        let _lease = state.try_enter().unwrap();
        Err(())
    };
    assert!(failed().is_err());
    assert!(state.try_enter().is_ok());
    let panic = std::panic::catch_unwind(|| {
        let _lease = state.try_enter().unwrap();
        panic!("simulated page failure");
    });
    assert!(panic.is_err());
    assert!(state.try_enter().is_ok());
}

#[test]
fn concurrent_inspections_fail_fast_instead_of_waiting_or_eviction() {
    let state = Inspections::default();
    let lease = state.try_enter().unwrap();
    std::thread::scope(|scope| {
        let other = scope.spawn(|| state.try_enter().is_err());
        assert!(other.join().unwrap());
    });
    drop(lease);
    assert!(state.try_enter().is_ok());
}

#[test]
fn moving_a_chat_to_another_worktree_requires_a_fresh_page_origin() {
    let draft = session(Root::Drafts, "same-name");
    let cached = Inspection {
        label: "agent-page".into(),
        revision: "live#1#index.html".into(),
        session: draft.clone(),
        used: Instant::now(),
    };
    let mut moved = (*draft).clone();
    moved.worktree = std::env::current_dir().unwrap();
    assert!(!cached.same_origin(&moved));
    assert!(cached.needs_reload(&moved, "live#1#index.html", false));
    assert!(cached.same_origin(&session(Root::Saved, "published-name")));
}

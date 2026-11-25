use super::{project_ready_to_release, registered_draft, unload_args};
use crate::studio::{files::Root, test_project::project};
use serde_json::json;
use std::sync::atomic::Ordering;

#[test]
fn draft_unload_mode_preserves_save_and_selects_explicit_discard() {
    assert_eq!(
        unload_args("cp_draft", None),
        json!({"projectId":"cp_draft","discard":false})
    );
    assert_eq!(
        unload_args("cp_draft", Some(std::path::Path::new("/owned/draft"))),
        json!({"projectId":"cp_draft","discard":true,"projectDir":"/owned/draft"})
    );
}

#[test]
fn discard_cannot_forget_a_saved_project_or_another_draft() {
    let mut owned = project(std::env::temp_dir(), 1);
    let saved = std::sync::Arc::get_mut(&mut owned).unwrap();
    let grant = saved.grant.clone();
    let slug = saved.slug.clone();
    assert!(registered_draft(saved, &grant, &slug).is_err());
    saved.root = Root::Drafts;
    assert!(registered_draft(saved, &grant, &slug).is_ok());
    assert!(registered_draft(saved, &grant, "different-draft").is_err());
    let mut foreign = grant;
    foreign.thread_id = "another-thread".into();
    assert!(registered_draft(saved, &foreign, &slug).is_err());
}

#[test]
fn publish_and_discard_wait_while_active_generations_or_exports_run() {
    let owned = project(std::env::temp_dir(), 1);
    assert!(project_ready_to_release(&owned, false));
    assert!(!project_ready_to_release(&owned, true));
    owned.active_generations.store(1, Ordering::Release);
    assert!(!project_ready_to_release(&owned, false));
    owned.active_generations.store(0, Ordering::Release);
    assert!(project_ready_to_release(&owned, false));
}

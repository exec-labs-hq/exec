//! Public Task surfaces share one visibility rule; raw worker reads remain internal.
use super::*;
#[path = "navigation_visibility_fixture.rs"]
mod fixture;
use fixture::*;

#[test]
fn current_task_sessions_hide_workers_across_personal_and_legacy_scopes() {
    let f = fixture();
    for (scope, parent, child) in &f.scopes {
        let rows = f
            .store
            .conversation_list_items_for_sessions("user-1", scope, &[parent.clone(), child.clone()])
            .unwrap();
        assert_eq!(
            rows.iter()
                .map(|r| r.conversation_id.as_str())
                .collect::<Vec<_>>(),
            vec![parent.as_str()]
        );
    }
}

#[test]
fn task_restore_ignores_a_worker_pointer_written_by_real_child_activity() {
    let f = fixture();
    for (scope, parent, child) in &f.scopes {
        activity(&f.store, child);
        let pointer: String = f
            .store
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT last_active_conversation_id FROM threads WHERE id=?1",
                [scope],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            &pointer, child,
            "the regression uses the actual ledger pointer writer"
        );
        let restored = f
            .store
            .thread_last_active_restore("user-1", scope, 10)
            .unwrap()
            .unwrap();
        assert_eq!(
            &restored.binding.id, parent,
            "restore must select a visible coordinator"
        );
    }
}

#[test]
fn task_navigation_refuses_worker_ids_but_raw_worker_history_remains_readable() {
    let f = fixture();
    for (_, parent, child) in &f.scopes {
        assert!(f.store.open_conversation("user-1", child, 10).is_err());
        assert!(f
            .store
            .conversation_binding("user-1", child)
            .unwrap()
            .is_some());
        assert!(f
            .store
            .conversation_timeline("user-1", child, 0, 10)
            .is_ok());
        assert_eq!(
            &f.store
                .open_conversation("user-1", parent, 10)
                .unwrap()
                .binding
                .id,
            parent
        );
    }
}

#[test]
fn archived_task_lookup_refuses_hidden_children_and_root_cleanup_still_includes_them() {
    let f = fixture();
    archive_rows(&f);
    for (scope, parent, child) in &f.scopes {
        assert!(f
            .store
            .archived_task_scope("user-1", child)
            .unwrap()
            .is_none());
        assert_eq!(
            f.store
                .archived_task_scope("user-1", parent)
                .unwrap()
                .as_ref(),
            Some(scope)
        );
        assert!(f
            .store
            .archived_task_deletion_data("user-1", child)
            .is_err());
    }
    let data = f
        .store
        .archived_task_deletion_data("user-1", "personal-b")
        .unwrap();
    assert_eq!(data.conversation_ids.len(), 2);
    assert!(data.conversation_ids.iter().any(|id| id == "child-b"));
    assert!(data.personal_scope.is_some());
}

#[test]
fn archived_task_restore_refuses_worker_ids_but_keeps_the_parent_restorable() {
    let f = fixture();
    archive_rows(&f);
    for (_, parent, child) in &f.scopes {
        assert!(f.store.restore_archived_task("user-1", child).is_err());
        assert!(f.store.restore_archived_task("user-1", parent).is_ok());
    }
}

#[test]
fn task_lists_and_archives_still_show_roots_across_every_task_thread() {
    let f = fixture();
    let active = f.store.tasks_page_all("user-1", None, 50).unwrap();
    assert_eq!(active.tasks.len(), 4);
    assert!(active
        .tasks
        .iter()
        .all(|r| !r.conversation_id.contains("child")));
    for (scope, _, _) in &f.scopes {
        assert!(f
            .store
            .tasks_page("user-1", scope, None, 50)
            .unwrap()
            .tasks
            .iter()
            .all(|r| !r.conversation_id.contains("child")));
    }
    archive_rows(&f);
    let archived = f.store.archived_tasks_page_all("user-1", None, 50).unwrap();
    assert_eq!(archived.tasks.len(), 4);
    assert!(archived
        .tasks
        .iter()
        .all(|r| !r.conversation_id.contains("child")));
}

#[test]
fn project_worker_navigation_current_sessions_and_restore_keep_existing_behavior() {
    let f = project_fixture();
    let (scope, parent, child) = &f.scopes[0];
    let current = f
        .store
        .conversation_list_items_for_sessions("user-1", scope, &[parent.clone(), child.clone()])
        .unwrap();
    assert_eq!(current.len(), 2);
    activity(&f.store, child);
    assert_eq!(
        &f.store
            .thread_last_active_restore("user-1", scope, 10)
            .unwrap()
            .unwrap()
            .binding
            .id,
        child
    );
    assert!(f.store.open_conversation("user-1", child, 10).is_ok());
}

#[test]
fn a_saved_visible_legacy_task_pointer_wins_over_a_newer_visible_task() {
    let f = fixture();
    let (scope, _, _) = &f.scopes[0];
    f.store
        .open_conversation("user-1", "legacy-old", 10)
        .unwrap();
    assert_eq!(
        f.store
            .thread_last_active_restore("user-1", scope, 10)
            .unwrap()
            .unwrap()
            .binding
            .id,
        "legacy-old"
    );
}

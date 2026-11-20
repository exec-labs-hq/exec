use super::{BrowserState, PageUnavailable};
use crate::browser::nav_history::TabNav;
use exec_domain::orchestration::service::PersonalOwner;

fn owner(user: &str, task: &str, worker: Option<(&str, i64)>) -> PersonalOwner {
    PersonalOwner {
        user_id: user.into(),
        thread_id: format!("thread-{task}"),
        task_id: task.into(),
        source_conversation_id: worker.map_or(task.into(), |(id, _)| format!("chat-{id}")),
        run_id: Some("run-1".into()),
        worker_id: worker.map(|(id, _)| id.into()),
        generation: worker.map(|(_, generation)| generation),
    }
}

fn page(state: &BrowserState, id: &str, owner: Option<PersonalOwner>) {
    let mut nav = TabNav::default();
    nav.on_navigated("https://example.test/");
    let label = format!("browser-{id}");
    state.tabs.lock().unwrap().insert(label.clone(), nav);
    if let Some(owner) = owner {
        state.capture_owner(&label, owner, None);
    }
    state.retain_for_agent(&label);
}

#[test]
fn a_captured_owner_is_in_the_event_snapshot_and_the_task_inventory_with_a_stable_id() {
    let state = BrowserState::default();
    page(&state, "a", Some(owner("u1", "task-1", None)));
    page(&state, "b", None);

    let snapshots = state.agent_tab_snapshots(Some("u1")).unwrap();
    let owned = snapshots
        .iter()
        .find(|tab| tab.tab_id == "browser:a")
        .unwrap();
    assert_eq!(owned.owner.as_ref().unwrap().task_id, "task-1");
    assert!(snapshots
        .iter()
        .find(|tab| tab.tab_id == "browser:b")
        .unwrap()
        .owner
        .is_none());

    let pages = state.task_pages("u1", "task-1");
    assert_eq!(pages.len(), 1);
    assert_eq!(pages[0].resource_id, "browser:a");
    assert!(state.task_pages("u1", "task-2").is_empty());
}

#[test]
fn another_or_missing_account_never_sees_or_opens_a_captured_owner() {
    let state = BrowserState::default();
    page(&state, "a", Some(owner("u1", "task-1", None)));
    page(&state, "b", None);

    for account in [Some("u2"), None] {
        let labels: Vec<String> = state
            .agent_tab_snapshots(account)
            .unwrap()
            .into_iter()
            .map(|tab| tab.label)
            .collect();
        assert_eq!(labels, ["browser-b"]);
    }
    assert!(state.task_pages("u2", "task-1").is_empty());
    assert_eq!(
        state.validate_task_page("u2", "task-1", "browser:a"),
        Err(PageUnavailable)
    );
    assert_eq!(state.agent_tab_count().unwrap(), 2);
}

#[test]
fn worker_pages_keep_their_own_attempt_and_resolve_to_the_root_task() {
    let state = BrowserState::default();
    page(&state, "g1", Some(owner("u1", "task-1", Some(("w", 1)))));
    page(&state, "g2", Some(owner("u1", "task-1", Some(("w", 2)))));

    let pages = state.task_pages("u1", "task-1");
    let generations: Vec<_> = pages.iter().map(|page| page.owner.generation).collect();
    assert_eq!(generations, [Some(1), Some(2)]);
    assert!(pages
        .iter()
        .all(|page| page.owner.worker_id.as_deref() == Some("w")));
    assert!(state
        .validate_task_page("u1", "task-1", "browser:g2")
        .is_ok());
}

#[test]
fn a_closed_or_late_page_loses_its_owner_and_a_released_page_keeps_it_without_agent_authority() {
    let state = BrowserState::default();
    page(&state, "a", Some(owner("u1", "task-1", None)));
    page(&state, "b", Some(owner("u1", "task-1", None)));

    state.release_from_agent("browser-a");
    assert!(state
        .agent_tab_snapshots(Some("u1"))
        .unwrap()
        .iter()
        .all(|tab| tab.label != "browser-a"));
    assert!(state
        .validate_task_page("u1", "task-1", "browser:a")
        .is_ok());

    state.tabs.lock().unwrap().remove("browser-b");
    assert_eq!(
        state.validate_task_page("u1", "task-1", "browser:b"),
        Err(PageUnavailable)
    );
    state.forget_lifecycle("browser-b");
    assert!(state.owner_of("browser-b").is_none());
}

#[test]
fn a_task_page_is_created_only_for_a_pending_person_admission() {
    let state = BrowserState::default();
    // A closed Task page and an unknown label were never admitted: nothing may recreate them.
    assert!(!state.has_pending_person_page("browser-closed"));

    state
        .admit_person_page(
            "browser-fresh",
            "browser:r",
            owner("u1", "task-1", None),
            None,
            false,
        )
        .unwrap();
    assert!(state.has_pending_person_page("browser-fresh"));

    // Once the page exists it is adopted, not created again, and closing it forgets the admission.
    page(&state, "fresh", None);
    assert!(!state.has_pending_person_page("browser-fresh"));
    state.forget_lifecycle("browser-fresh");
    state.tabs.lock().unwrap().remove("browser-fresh");
    assert!(!state.has_pending_person_page("browser-fresh"));
}

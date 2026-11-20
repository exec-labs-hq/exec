use super::{create, list, open, TaskBrowserOpen};
use crate::browser::nav_history::TabNav;
use crate::browser::{BrowserState, PageUnavailable};
use exec_domain::orchestration::service::{
    PersonalOwner, ReceiptOwner, SavedBrowserPage, TaskBrowserPages,
};

const LOGICAL: &str = "browser:11111111-1111-4111-8111-111111111111";

fn owner(user: &str) -> PersonalOwner {
    PersonalOwner {
        user_id: user.into(),
        thread_id: "thread".into(),
        task_id: "task".into(),
        source_conversation_id: "task".into(),
        run_id: None,
        worker_id: None,
        generation: None,
    }
}

fn saved(resource_id: &str) -> SavedBrowserPage {
    SavedBrowserPage {
        resource_id: resource_id.into(),
        url: "https://example.test/saved".into(),
        owner: ReceiptOwner {
            thread_id: "thread".into(),
            task_id: "task".into(),
            source_conversation_id: "task".into(),
            run_id: None,
            worker_id: None,
            generation: None,
        },
    }
}

fn task(user: &str, pages: Vec<SavedBrowserPage>) -> TaskBrowserPages {
    TaskBrowserPages {
        user_id: user.into(),
        thread_id: "thread".into(),
        task_id: "task".into(),
        writable: true,
        pages,
    }
}

#[test]
fn a_person_can_open_and_release_a_blank_tab_owned_by_one_writable_task() {
    let state = BrowserState::default();
    let mut task = task("u1", vec![]);
    task.writable = false;
    assert_eq!(create(&state, &task, None), Err(PageUnavailable));
    task.writable = true;

    let created = create(&state, &task, None).unwrap();
    let label = &created.tab.webview_label;
    assert_eq!(created.resource_id, created.tab.id);
    assert_eq!(created.thread_id, task.thread_id);
    assert!(created.tab.url.is_empty());
    assert!(state.has_pending_person_page(label));
    assert_eq!(state.owner_of(label), Some(owner("u1")));
    assert!(!state.is_agent_owned(label));
    assert!(state.tabs.lock().unwrap().is_empty());
    assert!(list(&state, &task).resources.is_empty());

    state.cancel_pending_person_page(label);
    assert!(state.owner_of(label).is_none());
    assert!(!state.has_pending_person_page(label));
}

#[test]
fn a_console_reload_forgets_blank_tabs_without_a_page() {
    let state = BrowserState::default();
    let task = task("u1", vec![]);
    let created = create(&state, &task, None).unwrap();
    let label = &created.tab.webview_label;
    state.forget_console_admissions();
    assert!(state.owner_of(label).is_none());
    assert!(!state.has_pending_person_page(label));
}

fn live_page(state: &BrowserState, uuid: &str) {
    let mut nav = TabNav::default();
    nav.on_navigated("https://example.test/live");
    state
        .tabs
        .lock()
        .unwrap()
        .insert(format!("browser-{uuid}"), nav);
    state.capture_owner(&format!("browser-{uuid}"), owner("u1"), None);
}

#[test]
fn a_live_page_lists_and_opens_with_its_agent_claim_untouched() {
    let state = BrowserState::default();
    live_page(&state, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    state.retain_for_agent("browser-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    let task = task("u1", vec![]);

    assert_eq!(list(&state, &task).resources[0].state, "live");
    let TaskBrowserOpen::Opened { tab, resource } = open(
        &state,
        &task,
        "browser:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        false,
        None,
    )
    .unwrap() else {
        panic!("expected a live page");
    };
    assert_eq!(resource.state, "live");
    assert!(
        tab.agent_owned,
        "opening reports, and does not change, who controls the page"
    );
    assert_eq!(
        tab.webview_label,
        "browser-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    );
}

#[test]
fn another_account_sees_no_live_page_of_this_one() {
    let state = BrowserState::default();
    live_page(&state, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");

    assert!(list(&state, &task("u2", vec![])).resources.is_empty());
    assert_eq!(
        open(
            &state,
            &task("u2", vec![]),
            "browser:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            true,
            None
        ),
        Err(PageUnavailable)
    );
}

#[test]
fn after_a_restart_a_saved_page_is_unavailable_until_the_person_explicitly_reopens_it() {
    let state = BrowserState::default();
    let task = task("u1", vec![saved(LOGICAL)]);
    assert_eq!(list(&state, &task).resources[0].state, "saved");

    let TaskBrowserOpen::Unavailable { reopen_url, .. } =
        open(&state, &task, LOGICAL, false, None).unwrap()
    else {
        panic!("a background open must not create a page");
    };
    assert_eq!(reopen_url.as_deref(), Some("https://example.test/saved"));
    assert!(state.owners.lock().unwrap().is_empty() && state.tabs.lock().unwrap().is_empty());
}

#[test]
fn an_explicit_reopen_admits_one_fresh_person_page_under_the_same_logical_id() {
    let state = BrowserState::default();
    let task = task("u1", vec![saved(LOGICAL)]);

    let TaskBrowserOpen::Opened { tab, resource } =
        open(&state, &task, LOGICAL, true, None).unwrap()
    else {
        panic!("expected an admission");
    };
    assert_eq!(resource.resource_id, LOGICAL);
    assert!(!tab.agent_owned);
    assert_ne!(tab.id, LOGICAL);
    assert_eq!(tab.webview_label, tab.id.replace(':', "-"));
    assert!(!state.is_agent_owned(&tab.webview_label));
    assert!(state.agent_tab_snapshots(Some("u1")).unwrap().is_empty());

    // Opening again before the pane creates it reuses the admission instead of piling up pages.
    let TaskBrowserOpen::Opened { tab: again, .. } =
        open(&state, &task, LOGICAL, true, None).unwrap()
    else {
        panic!()
    };
    assert_eq!(again.webview_label, tab.webview_label);

    // Once the pane creates it, the logical id resolves to the live person-owned page.
    let mut nav = TabNav::default();
    nav.on_navigated("https://example.test/saved");
    state
        .tabs
        .lock()
        .unwrap()
        .insert(tab.webview_label.clone(), nav);
    let page = state.validate_task_page("u1", "task", LOGICAL).unwrap();
    assert!(page.person_owned);
    assert_eq!(page.label, tab.webview_label);
}

#[test]
fn unknown_resources_and_a_flood_of_reopens_are_refused() {
    let state = BrowserState::default();
    assert_eq!(
        open(&state, &task("u1", vec![]), LOGICAL, true, None),
        Err(PageUnavailable)
    );

    let pages: Vec<_> = (0..20)
        .map(|n| saved(&format!("browser:{n:08}-1111-4111-8111-111111111111")))
        .collect();
    let task = task("u1", pages.clone());
    let admitted = pages
        .iter()
        .filter(|page| open(&state, &task, &page.resource_id, true, None).is_ok())
        .count();
    assert_eq!(admitted, 16);
}

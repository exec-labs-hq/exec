use super::AccountFence;
use crate::browser::nav_history::TabNav;
use crate::browser::BrowserState;
use exec_domain::orchestration::service::PersonalOwner;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

fn owner() -> PersonalOwner {
    PersonalOwner {
        user_id: "account-a".into(),
        thread_id: "thread".into(),
        task_id: "task".into(),
        source_conversation_id: "task".into(),
        run_id: None,
        worker_id: None,
        generation: None,
    }
}

/// An auth service stand-in: the epoch only ever moves forward, as `transition_epoch` does.
fn account() -> (Arc<AtomicU64>, AccountFence) {
    let epoch = Arc::new(AtomicU64::new(1));
    let reader = epoch.clone();
    let fence = AccountFence::new(1, Arc::new(move || reader.load(Ordering::Acquire)));
    (epoch, fence)
}

fn page(state: &BrowserState, label: &str, fence: Option<AccountFence>) {
    let mut nav = TabNav::default();
    nav.on_navigated("https://private.example.test/inbox");
    state.tabs.lock().unwrap().insert(label.into(), nav);
    if let Some(fence) = fence {
        state.capture_owner(label, owner(), Some(fence));
    }
}

#[test]
fn a_known_label_alone_no_longer_lets_account_a_page_be_driven_while_b_is_current() {
    let (epoch, fence) = account();
    let state = BrowserState::default();
    page(&state, "browser-a", Some(fence));
    page(&state, "browser-project", None);
    assert!(state.tabs.lock().unwrap().contains_key("browser-a"));
    assert!(
        state.check_access("browser-a").is_ok(),
        "account A may drive its own page"
    );

    epoch.store(2, Ordering::Release); // B signs in

    assert!(
        state.check_access("browser-a").is_err(),
        "A's retained label is refused for B"
    );
    assert!(!state.account_live("browser-a"));
    assert!(
        state.check_access("browser-project").is_ok(),
        "ownerless project pages are unchanged"
    );
}

#[test]
fn signing_back_in_as_a_does_not_revive_an_old_page() {
    let (epoch, fence) = account();
    let state = BrowserState::default();
    page(&state, "browser-a", Some(fence));

    epoch.store(2, Ordering::Release); // B
    epoch.store(3, Ordering::Release); // A again

    assert!(state.check_access("browser-a").is_err());
    assert_eq!(state.stale_account_labels(), ["browser-a"]);
}

#[test]
fn a_person_page_stays_theirs_after_its_agent_session_ends() {
    let (_epoch, fence) = account();
    let state = BrowserState::default();
    page(&state, "browser-a", Some(fence));
    state.retain_for_agent("browser-a");

    state.release_from_agent("browser-a");

    assert!(state.check_access("browser-a").is_ok());
}

#[test]
fn old_account_pages_stay_reclaimable_through_the_internal_lifecycle() {
    let (epoch, fence) = account();
    let state = BrowserState::default();
    page(&state, "browser-a", Some(fence));
    page(&state, "browser-project", None);
    epoch.store(2, Ordering::Release);

    // Cleanup finds the stale page without the command gate, and forgetting it needs none either.
    assert_eq!(state.stale_account_labels(), ["browser-a"]);
    state.forget_lifecycle("browser-a");
    state.tabs.lock().unwrap().remove("browser-a");

    assert!(state.stale_account_labels().is_empty());
    assert!(state.owner_of("browser-a").is_none());
    assert!(state.check_access("browser-project").is_ok());
}

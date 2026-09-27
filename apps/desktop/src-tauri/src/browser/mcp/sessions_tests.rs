use super::*;
use crate::browser::mcp::capacity::{MAX_AGENT_TABS, MAX_TABS_PER_SESSION};

fn open(_: &str) -> bool {
    true
}

/// Reserve and confirm, as a successful `browser_open` does.
fn add(tabs: &AgentTabs, session: &str, label: &str) -> u32 {
    let number = tabs.reserve(session, label, open).unwrap();
    tabs.opened(session, number);
    number
}

#[test]
fn each_chat_numbers_and_reaches_only_its_own_tabs() {
    let tabs = AgentTabs::default();
    assert_eq!(add(&tabs, "a", "browser-1"), 1);
    assert_eq!(add(&tabs, "a", "browser-2"), 2);
    assert_eq!(add(&tabs, "b", "browser-3"), 1);
    assert_eq!(tabs.get("a", 2, open).unwrap().label, "browser-2");
    assert_eq!(tabs.get("b", 1, open).unwrap().label, "browser-3");
    assert!(tabs.get("b", 2, open).is_err(), "b never opened a tab 2");
    assert_eq!(
        tabs.inventory("a", open).tabs,
        [(1, "browser-1".to_owned()), (2, "browser-2".to_owned())]
    );
}

#[test]
fn numbers_are_never_reused_within_a_chat() {
    let tabs = AgentTabs::default();
    add(&tabs, "a", "browser-1");
    tabs.forget("a", 1);
    assert_eq!(add(&tabs, "a", "browser-2"), 2);
    assert!(tabs.get("a", 1, open).is_err());
}

#[test]
fn a_tab_the_person_closed_is_gone_and_frees_its_slot() {
    let tabs = AgentTabs::default();
    for n in 0..MAX_TABS_PER_SESSION {
        add(&tabs, "a", &format!("browser-{n}"));
    }
    assert!(tabs.reserve("a", "browser-extra", open).is_err());
    let all_but_first = |label: &str| label != "browser-0";
    assert!(tabs.get("a", 1, all_but_first).is_err());
    assert!(tabs.reserve("a", "browser-extra", all_but_first).is_ok());
}

#[test]
fn a_session_limit_error_names_its_exact_capacity_and_handles() {
    let tabs = AgentTabs::default();
    for n in 0..MAX_TABS_PER_SESSION {
        add(&tabs, "a", &format!("browser-{n}"));
    }

    let error = tabs.reserve("a", "browser-extra", open).unwrap_err();

    assert!(error.message().contains("8 of 8 active tabs"));
    assert!(error.message().contains("1, 2, 3, 4, 5, 6, 7, 8"));
}

#[test]
fn a_capacity_error_does_not_suggest_tabs_still_opening() {
    let tabs = AgentTabs::default();
    for n in 0..MAX_TABS_PER_SESSION {
        tabs.reserve("a", &format!("browser-{n}"), open).unwrap();
    }

    let error = tabs.reserve("a", "browser-extra", open).unwrap_err();

    assert_eq!(error.details()["tabs"], serde_json::json!([]));
    assert!(!error.message().contains("browser_close"));
}

#[test]
fn the_total_across_chats_is_bounded_without_leaking_other_handles() {
    let tabs = AgentTabs::default();
    for n in 0..(MAX_AGENT_TABS - 1) {
        let session = format!("s{}", n / MAX_TABS_PER_SESSION);
        add(&tabs, &session, &format!("browser-{n}"));
    }
    add(&tabs, "mine", "browser-mine");

    let error = tabs.reserve("mine", "browser-extra", open).unwrap_err();
    let message = error.message();

    assert!(message.contains("24 of 24 active tabs"));
    assert!(message.contains("This chat's active tab handles: 1"));
    assert!(!message.contains("browser-"));
}

#[test]
fn inventory_prunes_every_chat_before_reporting_global_capacity() {
    let tabs = AgentTabs::default();
    add(&tabs, "a", "browser-live");
    add(&tabs, "b", "browser-closed");

    let inventory = tabs.inventory("a", |label| label == "browser-live");

    assert_eq!(inventory.tabs, [(1, "browser-live".to_owned())]);
    assert_eq!(
        inventory.capacity.as_json(),
        serde_json::json!({
            "session": { "active": 1, "limit": 8 },
            "global": { "active": 1, "limit": 24 },
        })
    );
}

#[test]
fn an_ended_chat_can_no_longer_reach_its_tabs() {
    let tabs = AgentTabs::default();
    add(&tabs, "a", "browser-1");
    tabs.end("a");
    assert!(tabs.get("a", 1, open).is_err());
    assert!(tabs.inventory("a", open).tabs.is_empty());
}

#[test]
fn ending_a_chat_returns_its_open_pages_and_frees_the_agent_cap() {
    let tabs = AgentTabs::default();
    for n in 0..MAX_AGENT_TABS {
        let session = format!("s{}", n / MAX_TABS_PER_SESSION);
        add(&tabs, &session, &format!("browser-{n}"));
    }

    let released = tabs.end("s0");

    assert_eq!(
        released,
        (0..MAX_TABS_PER_SESSION)
            .map(|n| format!("browser-{n}"))
            .collect::<Vec<_>>()
    );
    assert!(tabs.reserve("fresh", "browser-extra", open).is_ok());
}

#[test]
fn ending_a_chat_returns_an_opening_reservation() {
    let tabs = AgentTabs::default();
    let number = tabs.reserve("a", "browser-opening", open).unwrap();

    assert_eq!(tabs.end("a"), ["browser-opening"]);
    assert!(!tabs.opened("a", number));
}

#[test]
fn ending_every_chat_drains_each_retained_label_once() {
    let tabs = AgentTabs::default();
    add(&tabs, "a", "browser-1");
    add(&tabs, "a", "browser-2");
    add(&tabs, "b", "browser-3");

    let mut released = tabs.end_all();
    released.sort();

    assert_eq!(released, ["browser-1", "browser-2", "browser-3"]);
    assert!(tabs.end_all().is_empty());
}

#[test]
fn a_tab_still_opening_survives_a_parallel_open_and_is_not_yet_reachable() {
    let tabs = AgentTabs::default();
    let nothing_open = |_: &str| false;
    let first = tabs.reserve("a", "browser-1", nothing_open).unwrap();
    let second = tabs.reserve("a", "browser-2", nothing_open).unwrap();
    assert!(
        tabs.get("a", first, open).is_err(),
        "not usable until opened"
    );
    tabs.opened("a", first);
    tabs.opened("a", second);
    assert_eq!(tabs.get("a", first, open).unwrap().label, "browser-1");
    assert_eq!(tabs.inventory("a", open).tabs.len(), 2);
}

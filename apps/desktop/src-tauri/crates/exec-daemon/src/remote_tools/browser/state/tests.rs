//! Lease release and live port revocation over the pure Browser state (no Chromium).

use std::path::PathBuf;

use super::{BrowserState, CallerScope, PortGrants};
use crate::remote_tools::browser::egress::loopback_port;
use crate::remote_tools::browser::{BrowserSession, RemoteTab};

fn tab(number: u32, url: &str) -> RemoteTab {
    RemoteTab {
        number,
        resource_id: format!("browser:{number}"),
        url: url.to_owned(),
        title: String::new(),
        screenshot_path: PathBuf::new(),
        driver: None,
    }
}

fn scope(project: &str, conversation: Option<&str>) -> CallerScope {
    CallerScope {
        user_id: "owner".into(),
        project_id: project.to_owned(),
        thread_id: "thread".into(),
        conversation_id: conversation.map(str::to_owned),
        run_id: None,
        worktree: PathBuf::new(),
    }
}

fn session(project: &str, tabs: &[(u32, &str)]) -> BrowserSession {
    BrowserSession {
        scope: Some(scope(project, None)),
        active_tab: tabs.first().map(|(number, _)| *number),
        tabs: tabs.iter().map(|(n, url)| (*n, tab(*n, url))).collect(),
        ..Default::default()
    }
}

#[test]
fn revoked_port_retires_only_matching_loopback_tabs_in_the_project() {
    let mut state = BrowserState::default();
    state.sessions.insert(
        "a".into(),
        session(
            "p1",
            &[
                (1, "http://localhost:5173/"),
                (2, "https://93.184.216.34/"),
                (3, "http://127.0.0.1:3000/"),
            ],
        ),
    );
    state
        .sessions
        .insert("b".into(), session("p1", &[(1, "http://localhost:5173/x")]));
    state
        .sessions
        .insert("c".into(), session("p2", &[(1, "http://localhost:5173/")]));
    let grants = PortGrants::default();
    let project = scope("p1", None);
    grants.set(&project, 3000, true);
    let taken = state.take_revoked_tabs(&project, &grants);
    let urls: Vec<&str> = taken.iter().map(|tab| tab.url.as_str()).collect();
    assert_eq!(urls, ["http://localhost:5173/", "http://localhost:5173/x"]);
    assert_eq!(
        state.sessions["a"].tabs.keys().copied().collect::<Vec<_>>(),
        [2, 3]
    );
    assert_eq!(state.sessions["a"].active_tab, Some(2));
    assert!(state.sessions["b"].tabs.is_empty());
    assert_eq!(state.sessions["b"].active_tab, None);
    assert_eq!(state.sessions["c"].tabs.len(), 1);
}

#[test]
fn project_and_conversation_grants_are_live_and_owner_scoped() {
    let grants = PortGrants::default();
    let project = scope("project", None);
    let first = scope("project", Some("first"));
    let second = scope("project", Some("second"));
    let another_owner = CallerScope {
        user_id: "other".into(),
        ..first.clone()
    };
    grants.set(&project, 5173, true);
    grants.set(&first, 3000, true);
    assert_eq!(grants.effective(&first), [3000, 5173]);
    assert_eq!(grants.effective(&second), [5173]);
    assert!(grants.effective(&another_owner).is_empty());
    grants.set(&project, 5173, false);
    assert_eq!(grants.effective(&first), [3000]);
    assert!(grants.effective(&second).is_empty());
}

#[test]
fn session_survives_until_its_last_lease_is_released() {
    let mut state = BrowserState::default();
    state.acquire("conv", "h1");
    state.acquire("conv", "h2");
    state.sessions.insert(
        "conv".into(),
        session("p1", &[(1, "https://93.184.216.34/")]),
    );
    assert!(state.release("unknown").is_empty());
    assert!(state.release("h1").is_empty());
    assert!(state.sessions.contains_key("conv"));
    let ended = state.release("h2");
    assert_eq!(ended.len(), 1);
    assert_eq!(ended[0].0, "conv");
    assert!(state.sessions.is_empty());
    assert!(state.release("h2").is_empty());
}

#[test]
fn loopback_port_reads_only_local_targets() {
    assert_eq!(loopback_port("http://localhost:5173/a"), Some(5173));
    assert_eq!(loopback_port("http://[::1]:3000"), Some(3000));
    assert_eq!(loopback_port("http://127.0.0.1/"), Some(80));
    assert_eq!(loopback_port("https://93.184.216.34:8443/"), None);
}

//! Agents promoted from curated terminal to managed chat keep their history and
//! usage visibility without any stored managed-chat enablement.

use std::collections::HashSet;

use super::*;
use crate::store::PublicUser;
use crate::store::Store;

/// Promoted agents plus Prime Agent, the one remaining default-on curated agent.
const DEFAULT_VISIBLE: [&str; 7] = [
    "antigravity",
    "copilot",
    "cursor",
    "grok_build",
    "hermes",
    "kimi_code",
    "prime_agent",
];

fn store() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .upsert_user(&PublicUser {
            id: "user-1".into(),
            email: "dev@example.com".into(),
            email_verified: true,
            display_name: "Dev".into(),
            given_name: "D".into(),
            family_name: "Ev".into(),
            avatar_url: String::new(),
        })
        .unwrap();
    store
}

fn ids(store: &Store) -> Vec<String> {
    let mut ids: Vec<_> = resolve_enabled(store, "user-1", &HashSet::new())
        .unwrap()
        .into_iter()
        .map(|integration| integration.id)
        .collect();
    ids.sort();
    ids
}

#[test]
fn untouched_upgrade_still_discovers_promoted_agents_but_not_other_managed_ones() {
    let store = store();
    assert_eq!(ids(&store), DEFAULT_VISIBLE);
    assert!(
        store.enabled_harness_ids("user-1").unwrap().is_empty(),
        "visibility must not be written as managed chat enablement"
    );
}

#[test]
fn explicit_disable_sentinels_hide_a_promoted_agent() {
    let store = store();
    for key in [
        "!terminal:curated:copilot",
        "!kimi_code",
        "!terminal:curated:antigravity_cli",
    ] {
        store.set_harness_enabled("user-1", key, true, 1).unwrap();
    }
    assert_eq!(
        ids(&store),
        ["cursor", "grok_build", "hermes", "prime_agent"]
    );
}

#[test]
fn explicit_managed_enablement_adds_to_the_historical_set_once() {
    let store = store();
    store
        .set_harness_enabled("user-1", "copilot", true, 1)
        .unwrap();
    store
        .set_harness_enabled("user-1", "codex", true, 1)
        .unwrap();
    let resolved = ids(&store);
    assert_eq!(resolved.iter().filter(|id| *id == "copilot").count(), 1);
    assert!(resolved.contains(&"codex".to_string()));
    assert_eq!(resolved.len(), 8);
}

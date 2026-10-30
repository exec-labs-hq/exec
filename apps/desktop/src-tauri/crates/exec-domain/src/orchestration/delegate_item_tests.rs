use serde_json::json;

use super::*;

fn item(task: &str) -> DelegateItem {
    DelegateItem {
        name: None,
        role: Some("investigator".into()),
        spec: None,
        task: task.into(),
        title: None,
        agent: None,
        isolation: SwarmIsolation::Shared,
        base_commit_sha: None,
        depends_on: Vec::new(),
        key: None,
    }
}

fn field_of(item: &DelegateItem) -> String {
    item.validate().unwrap_err().details["field"]
        .as_str()
        .unwrap()
        .to_string()
}

#[test]
fn each_bad_value_is_named() {
    assert_eq!(item("ok").validate(), Ok(()));
    assert_eq!(field_of(&item("")), "task");
    assert_eq!(field_of(&item("   ")), "task");
    assert_eq!(field_of(&item(&"x".repeat(TASK_MAX_CHARS + 1))), "task");
    let mut bad = item("ok");
    bad.title = Some("t".repeat(TITLE_MAX_CHARS + 1));
    assert_eq!(field_of(&bad), "title");
    bad = item("ok");
    bad.name = Some("Not-A-Segment".into());
    assert_eq!(field_of(&bad), "name");
    bad = item("ok");
    bad.depends_on = vec!["fine".into(), "9bad".into()];
    assert_eq!(field_of(&bad), "dependsOn");
    bad = item("ok");
    bad.key = Some(String::new());
    assert_eq!(field_of(&bad), "key");
    bad = item("ok");
    bad.base_commit_sha = Some("abc123".into());
    assert_eq!(field_of(&bad), "baseCommitSha");
}

#[test]
fn a_repeat_is_the_same_request_whatever_the_order_of_its_dependencies() {
    let mut a = item("Map the API.");
    a.depends_on = vec!["one".into(), "two".into()];
    let mut b = a.clone();
    b.depends_on = vec!["two".into(), "one".into()];
    assert_eq!(a.identity("w1", None), b.identity("w1", None));
}

#[test]
fn what_the_caller_asked_changes_the_identity_and_the_parent_scopes_it() {
    let base = item("Map the API.").identity("w1", None);
    assert_ne!(
        base.item_key,
        item("Map the API now.").identity("w1", None).item_key
    );
    assert_ne!(
        base.item_key,
        item("Map the API.").identity("w2", None).item_key
    );
    let mut renamed = item("Map the API.");
    renamed.name = Some("api_map".into());
    assert_ne!(
        base.item_key,
        renamed.identity("w1", None).item_key,
        "two identical items need different names"
    );
    let mut isolated = item("Map the API.");
    isolated.isolation = SwarmIsolation::Worktree;
    assert_ne!(base.item_key, isolated.identity("w1", None).item_key);
    assert_eq!(base.item_key.len(), 64);
    assert_eq!(base.request_sha256.len(), 64);
}

#[test]
fn a_title_is_presentation_and_does_not_change_identity() {
    let mut titled = item("Map the API.");
    titled.title = Some("API map".into());
    assert_eq!(
        titled.identity("w1", None),
        item("Map the API.").identity("w1", None)
    );
}

#[test]
fn the_window_changes_the_request_but_not_the_key() {
    let none = item("x").identity("w1", None);
    let eight = item("x").identity("w1", Some(8));
    assert_eq!(none.item_key, eight.item_key);
    assert_ne!(
        none.request_sha256, eight.request_sha256,
        "same key, different request: a conflict"
    );
}

#[test]
fn a_callers_key_keeps_the_key_while_the_content_changes_the_request() {
    let mut keyed = item("first");
    keyed.key = Some("run-7".into());
    let mut edited = item("second");
    edited.key = Some("run-7".into());
    let (a, b) = (keyed.identity("w1", None), edited.identity("w1", None));
    assert_eq!(a.item_key, b.item_key);
    assert_ne!(a.request_sha256, b.request_sha256);
    assert_ne!(
        a.item_key,
        item("first").identity("w1", None).item_key,
        "a derived key is not the caller's key"
    );
}

#[test]
fn the_default_name_is_the_role_then_six_characters_of_the_key() {
    let item = item("x");
    let identity = item.identity("w1", None);
    let name = item.resolved_name(&identity);
    assert_eq!(name, format!("investigator_{}", &identity.item_key[..6]));
    assert!(is_valid_name(&name));
}

#[test]
fn a_chosen_name_is_kept_and_an_odd_stem_still_makes_a_valid_name() {
    let mut named = item("x");
    named.name = Some("api_map".into());
    assert_eq!(named.resolved_name(&named.identity("w1", None)), "api_map");

    for source in [
        "Code Reviewer!!",
        "  9lives",
        "***",
        "A-very-long-role-name-that-goes-past-the-limit-of-a-segment",
    ] {
        let mut odd = item("x");
        odd.role = Some(source.into());
        let name = odd.resolved_name(&odd.identity("w1", None));
        assert!(is_valid_name(&name), "{source:?} gave {name:?}");
    }
    let mut spec = item("x");
    spec.role = None;
    spec.spec = Some(json!({ "label": "Bench Runner" }));
    assert!(spec
        .resolved_name(&spec.identity("w1", None))
        .starts_with("bench_runner_"));
    spec.spec = Some(json!({ "instructions": "x" }));
    assert!(spec
        .resolved_name(&spec.identity("w1", None))
        .starts_with("agent_"));
}

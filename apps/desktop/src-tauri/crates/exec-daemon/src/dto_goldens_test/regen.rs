//! Shared golden helpers: regeneration flags, key coverage, and merge-writes.
//! Included by `#[path]` from both the daemon and the desktop shell tests.

use std::collections::BTreeSet;
use std::path::Path;

use serde_json::Value;

/// Either flag set to exactly `1` asks the test to rewrite the goldens.
pub const REGEN_FLAGS: [&str; 2] = ["EXEC_WRITE_DTO_GOLDENS", "UPDATE_DTO_GOLDENS"];

/// The shell test asserts its canonical serializer output has this exact key set.
pub const SHELL_KEYS: [&str; 3] = [
    "ClerkFapiResponse",
    "ClerkSessionReceipt",
    "OrganizationBootstrapPayload",
];

/// Pure so tests can cover both flags without touching the process env.
pub fn regen_requested(get: impl Fn(&str) -> Option<String>) -> bool {
    REGEN_FLAGS
        .iter()
        .any(|flag| get(flag).as_deref() == Some("1"))
}

pub fn regen_from_env() -> bool {
    regen_requested(|flag| std::env::var(flag).ok())
}

pub fn keys(value: &Value) -> BTreeSet<String> {
    value.as_object().unwrap().keys().cloned().collect()
}

/// Rewrite only the owned entries, preserving every other crate's entries.
pub fn write_entries(path: &Path, committed: &mut Value, owned: &Value) {
    let obj = committed.as_object_mut().expect("root object");
    for (key, value) in owned.as_object().unwrap() {
        obj.insert(key.clone(), value.clone());
    }
    std::fs::write(
        path,
        format!("{}\n", serde_json::to_string_pretty(committed).unwrap()),
    )
    .expect("write dto-goldens.json");
}

/// Compare owned entries against the committed file, key by key.
pub fn assert_entries_match(committed: &Value, owned: &Value) {
    for (key, expected) in owned.as_object().unwrap() {
        let actual = committed
            .get(key)
            .unwrap_or_else(|| panic!("dto-goldens.json is missing key '{key}'"));
        assert_eq!(
            actual, expected,
            "dto-goldens.json key '{key}' drifted from Rust serde definition"
        );
    }
}

#[test]
fn either_regeneration_flag_is_recognised() {
    let only = |name: &'static str, value: &'static str| {
        move |flag: &str| (flag == name).then(|| value.to_string())
    };
    assert!(regen_requested(only("EXEC_WRITE_DTO_GOLDENS", "1")));
    assert!(regen_requested(only("UPDATE_DTO_GOLDENS", "1")));
    assert!(!regen_requested(only("UPDATE_DTO_GOLDENS", "0")));
    assert!(!regen_requested(|_| None));
}

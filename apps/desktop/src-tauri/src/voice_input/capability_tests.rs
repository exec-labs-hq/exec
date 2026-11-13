//! The click-through overlays only listen for scenes, and no lesson window may start a drag.

use serde_json::Value;

fn capability(file: &str) -> Value {
    let path = format!("{}/capabilities/{file}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn all_capabilities() -> Vec<Value> {
    let dir = format!("{}/capabilities", env!("CARGO_MANIFEST_DIR"));
    let mut files: Vec<_> = std::fs::read_dir(dir).unwrap().flatten().collect();
    files.sort_by_key(|f| f.file_name());
    files
        .iter()
        .map(|f| capability(f.file_name().to_str().unwrap()))
        .collect()
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

fn grants(cap: &Value, permission: &str) -> bool {
    strings(&cap["permissions"]).iter().any(|p| p == permission)
}

const DRAG: &str = "core:window:allow-start-dragging";

#[test]
fn the_click_through_overlays_only_listen() {
    let overlays = capability("teach.json");
    assert_eq!(strings(&overlays["windows"]), ["teach-overlay-*"]);
    let mut granted = strings(&overlays["permissions"]);
    granted.sort();
    assert_eq!(
        granted,
        ["core:event:allow-listen", "core:event:allow-unlisten"]
    );
}

#[test]
fn no_lesson_window_may_start_a_drag() {
    for cap in all_capabilities() {
        let lesson = strings(&cap["windows"])
            .iter()
            .any(|w| w.starts_with("teach-"));
        if lesson {
            assert!(!grants(&cap, DRAG), "{}", cap["identifier"]);
        }
    }
}

#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The device default image model: validated, atomic, and never trusted blindly when read back.
use serde_json::json;

use super::{offered, read, write, FILE};

fn temp() -> std::path::PathBuf {
    std::env::temp_dir().join(format!("device-default-{}", uuid::Uuid::new_v4()))
}

#[test]
fn a_saved_model_reads_back_and_clearing_removes_it() {
    let directory = temp();
    assert_eq!(read(&directory), None, "no file is no preference");
    write(&directory, Some("openrouter:acme/draw")).unwrap();
    assert_eq!(read(&directory).as_deref(), Some("openrouter:acme/draw"));
    write(&directory, Some("openrouter:acme/other")).unwrap();
    assert_eq!(read(&directory).as_deref(), Some("openrouter:acme/other"));
    write(&directory, None).unwrap();
    assert_eq!(read(&directory), None);
    write(&directory, None).unwrap();
    let _ = std::fs::remove_dir_all(directory);
}

#[test]
fn an_empty_or_oversized_model_is_refused_and_changes_nothing() {
    let directory = temp();
    write(&directory, Some("openrouter:acme/draw")).unwrap();
    for bad in ["", &"x".repeat(257)] {
        assert_eq!(
            write(&directory, Some(bad)).unwrap_err().code,
            "model_not_allowed"
        );
    }
    assert_eq!(read(&directory).as_deref(), Some("openrouter:acme/draw"));
    let _ = std::fs::remove_dir_all(directory);
}

#[test]
fn a_malformed_or_oversized_file_reads_as_no_preference() {
    let directory = temp();
    std::fs::create_dir_all(&directory).unwrap();
    let path = directory.join(FILE);
    for contents in [
        "not json".to_owned(),
        r#"{"model":7}"#.to_owned(),
        r#"{"model":""}"#.to_owned(),
        r#"{}"#.to_owned(),
        format!(r#"{{"model":"{}"}}"#, "x".repeat(5000)),
    ] {
        std::fs::write(&path, contents).unwrap();
        assert_eq!(read(&directory), None);
    }
    let _ = std::fs::remove_dir_all(directory);
}

#[test]
fn only_a_model_the_catalog_lists_is_offered() {
    let raw = json!({"default":"m:a","models":[{"ref":"m:a","modes":["create"],"max_refs":0,"params":{}}]});
    assert!(offered(&raw, "m:a"));
    assert!(!offered(&raw, "m:gone"));
    assert!(
        !offered(&json!({"models":[]}), "m:a"),
        "an empty catalog offers nothing"
    );
}

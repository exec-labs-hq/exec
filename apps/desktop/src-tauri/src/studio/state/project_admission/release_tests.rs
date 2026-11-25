//! Releasing an idle project from the registry (contracts 11.11), so a moved folder can reopen under the
//! same identity without the "two folders use the same canvas identity" refusal.
use std::collections::HashMap;
use std::sync::atomic::Ordering;

use super::{admit, admit_checked, release_idle};
use crate::studio::commands::reserve_run;
use crate::studio::test_project::project;

#[test]
fn restoring_an_idle_read_only_canvas_replaces_its_old_grant_and_working_folders() {
    let mut registry = HashMap::new();
    let mut old = project(std::env::temp_dir(), 1);
    std::sync::Arc::get_mut(&mut old).unwrap().grant.read_only = true;
    admit(&mut registry, old).unwrap();
    let current = project(std::env::temp_dir(), 1);
    let admitted = admit(&mut registry, current.clone()).unwrap();
    assert!(!admitted.grant.read_only);
    assert!(std::sync::Arc::ptr_eq(&admitted, &current));
}

#[test]
fn an_idle_project_is_forgotten_so_the_same_identity_can_be_admitted_from_a_new_folder() {
    let mut registry = HashMap::new();
    let first = project(std::env::temp_dir().join("old"), 1);
    admit(&mut registry, first).unwrap();

    let moved = project(std::env::temp_dir().join("new"), 1);
    assert!(
        admit(&mut registry, moved.clone()).is_err(),
        "a stale entry refuses the moved folder"
    );
    release_idle(&mut registry, "cp_test").unwrap();
    assert!(registry.is_empty());
    admit(&mut registry, moved).unwrap();
}

#[test]
fn a_project_that_is_not_registered_is_already_released() {
    let mut registry = HashMap::new();
    release_idle(&mut registry, "cp_test").unwrap();
}

#[test]
fn a_project_with_a_run_or_a_pending_image_stays_registered() {
    let mut registry = HashMap::new();
    let held = project(std::env::temp_dir(), 1);
    admit(&mut registry, held.clone()).unwrap();

    reserve_run(&held).unwrap();
    assert_eq!(
        release_idle(&mut registry, "cp_test").unwrap_err().code,
        "busy"
    );
    assert!(registry.contains_key("cp_test"));

    held.runs.lock().unwrap().clear();
    held.active_generations.store(1, Ordering::Release);
    assert_eq!(
        release_idle(&mut registry, "cp_test").unwrap_err().code,
        "busy"
    );
    assert!(registry.contains_key("cp_test"));
}

#[test]
fn an_active_export_job_blocks_project_replacement() {
    let mut registry = HashMap::new();
    let mut old = project(std::env::temp_dir(), 1);
    std::sync::Arc::get_mut(&mut old).unwrap().grant.read_only = true;
    admit(&mut registry, old).unwrap();
    let current = project(std::env::temp_dir(), 1);
    assert_eq!(
        admit_checked(&mut registry, current.clone(), |id| id != "cp_test")
            .err()
            .unwrap()
            .code,
        "busy"
    );
    assert!(admit_checked(&mut registry, current, |_| true).is_ok());
}

#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Owning tests for the generation registry and memory budget (contracts 13.3).
//! Every wait is bounded; no thread or process is started.

use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::memory::{reservation_units, BUDGET_UNITS, UNIT_BYTES};
use super::registry::{GenerationRegistry, WorkHold, PER_USER, TOTAL};
use crate::studio::deadline::Deadline;
use crate::studio::state::Project;
use crate::studio::test_project;

fn project() -> Arc<Project> {
    test_project::project(PathBuf::from("/tmp/exec-generation-registry-test"), 1)
}

fn soon(milliseconds: u64) -> Deadline {
    Deadline(Instant::now() + Duration::from_millis(milliseconds))
}

#[test]
fn a_fifth_job_for_one_user_is_busy_until_one_real_owner_drops() {
    let registry = GenerationRegistry::new();
    let project = project();
    let slots: Vec<_> = (0..PER_USER)
        .map(|_| registry.admit("user-a", &project).unwrap())
        .collect();
    assert_eq!(project.active_generations.load(Ordering::SeqCst), PER_USER);
    assert_eq!(
        registry.admit("user-a", &project).err().unwrap().code,
        "busy"
    );
    // Another verified user is independent.
    let other = registry.admit("user-b", &project).unwrap();
    drop(slots);
    assert_eq!(project.active_generations.load(Ordering::SeqCst), 1);
    assert!(registry.admit("user-a", &project).is_ok());
    drop(other);
}

#[test]
fn the_seventeenth_global_job_is_busy_across_users() {
    let registry = GenerationRegistry::new();
    let project = project();
    let slots: Vec<_> = (0..TOTAL)
        .map(|index| registry.admit(&format!("user-{index}"), &project).unwrap())
        .collect();
    assert_eq!(registry.live().0, TOTAL);
    assert_eq!(
        registry.admit("user-new", &project).err().unwrap().code,
        "busy"
    );
    drop(slots);
    assert_eq!(registry.live(), (0, 0));
    assert_eq!(project.active_generations.load(Ordering::SeqCst), 0);
    assert!(registry.admit("user-new", &project).is_ok());
}

#[tokio::test]
async fn capacity_is_released_only_by_the_last_clone_of_the_work_hold() {
    let registry = GenerationRegistry::new();
    let project = project();
    let slot = registry.admit("user-a", &project).unwrap();
    let units = reservation_units(1, 0).unwrap();
    let permit = registry.memory.reserve(units, soon(1_000)).await.unwrap();
    let hold = WorkHold::new(slot, permit);
    let task = hold.clone(); // e.g. a blocking closure or an accepted settlement owner
    drop(hold); // the UI waiter or the logical timeout goes away
    assert_eq!(
        registry.live().0,
        1,
        "capacity released while real work remained"
    );
    assert_eq!(project.active_generations.load(Ordering::SeqCst), 1);
    assert_eq!(
        registry.memory.available_units(),
        BUDGET_UNITS as usize - units as usize
    );
    assert_eq!(task.memory_units(), units as usize);
    drop(task);
    assert_eq!(registry.live().0, 0);
    assert_eq!(project.active_generations.load(Ordering::SeqCst), 0);
    assert_eq!(registry.memory.available_units(), BUDGET_UNITS as usize);
}

#[test]
fn reservation_follows_the_contract_formula_and_one_four_image_job_fits() {
    let mib: u64 = 1024 * 1024;
    for count in 1..=4u8 {
        for refs in 0..=4usize {
            let success_cap = u64::from(count) * (50 * mib).div_ceil(3) * 4 + 64 * 1024;
            let bytes =
                3 * (success_cap + 48 * mib + u64::from(count) * 50 * mib + refs as u64 * 8 * mib);
            assert_eq!(
                u64::from(reservation_units(count, refs).unwrap()),
                bytes.div_ceil(UNIT_BYTES),
                "count {count} refs {refs}"
            );
        }
    }
    assert!(reservation_units(4, 4).unwrap() <= BUDGET_UNITS);
    assert!(2 * u64::from(reservation_units(4, 4).unwrap()) > u64::from(BUDGET_UNITS));
    assert_eq!(
        reservation_units(0, 0).err().unwrap().code,
        "invalid_request"
    );
    assert_eq!(
        reservation_units(5, 0).err().unwrap().code,
        "invalid_request"
    );
    assert_eq!(
        reservation_units(1, 5).err().unwrap().code,
        "invalid_arguments"
    );
}

#[tokio::test]
async fn a_second_large_job_waits_only_within_its_deadline_and_dispatches_nothing() {
    let registry = GenerationRegistry::new();
    let units = reservation_units(4, 4).unwrap();
    let first = registry.memory.reserve(units, soon(1_000)).await.unwrap();
    let started = Instant::now();
    let refused = registry.memory.reserve(units, soon(100)).await.unwrap_err();
    assert_eq!(refused.code, "timeout");
    assert!(started.elapsed() < Duration::from_secs(2));
    assert_eq!(
        registry.memory.available_units(),
        BUDGET_UNITS as usize - units as usize,
        "a refused wait must not hold budget"
    );
    drop(first);
    let second = registry.memory.reserve(units, soon(1_000)).await.unwrap();
    assert_eq!(second.num_permits(), units as usize);
}

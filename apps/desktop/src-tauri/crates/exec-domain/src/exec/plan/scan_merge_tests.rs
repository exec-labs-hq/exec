//! Which copy of a plan folder the board shows when several checkouts hold it.
//!
//! The most recently modified `plan.md` wins, because a person editing the
//! file by hand does not touch the `updated` line, and the board must still
//! show what they wrote.

use std::fs::File;
use std::path::Path;
use std::time::{Duration, SystemTime};

use super::board::board_item;
use super::scan::{locate_folder, scan_checkouts};
use super::scan_tests::{checkout, paths, plan, put};

/// Set a file's modification time to a fixed offset, so ordering never
/// depends on how fast the test wrote the files.
pub(super) fn set_modified(root: &Path, folder: &str, file: &str, seconds: u64) {
    let path = root.join(".exec/plans").join(folder).join(file);
    File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(1_800_000_000 + seconds))
        .unwrap();
}

#[test]
fn the_same_folder_in_two_checkouts_is_one_card_and_the_last_edited_copy_wins() {
    let (first, second) = (checkout(), checkout());
    put(
        &first,
        "EXE-42-port",
        "plan.md",
        &plan(42, "planned", "2026-10-02T10:00:00Z"),
    );
    put(
        &second,
        "EXE-42-port",
        "plan.md",
        &plan(42, "building", "2026-10-02T12:00:00Z"),
    );
    set_modified(&first, "EXE-42-port", "plan.md", 10);
    set_modified(&second, "EXE-42-port", "plan.md", 20);

    let scan = scan_checkouts(&paths(&[&first, &second]));

    assert_eq!(scan.plans.len(), 1);
    assert_eq!(board_item(&scan.plans[0]).lane, "building");
    assert_eq!(
        locate_folder(&paths(&[&first, &second]), "EXE-42-port"),
        Some(second.join(".exec/plans/EXE-42-port"))
    );
}

#[test]
fn a_hand_edit_wins_even_though_it_leaves_the_updated_line_older() {
    let (agent, person) = (checkout(), checkout());
    // The agent's copy carries the newer `updated` line.
    put(
        &agent,
        "EXE-42-port",
        "plan.md",
        &plan(42, "planned", "2026-10-02T12:00:00Z"),
    );
    // A person then approves the other copy by editing only the status line.
    put(
        &person,
        "EXE-42-port",
        "plan.md",
        &plan(42, "approved", "2026-10-02T10:00:00Z"),
    );
    set_modified(&agent, "EXE-42-port", "plan.md", 10);
    set_modified(&person, "EXE-42-port", "plan.md", 20);

    let scan = scan_checkouts(&paths(&[&agent, &person]));

    assert_eq!(board_item(&scan.plans[0]).lane, "approved");
    assert_eq!(
        locate_folder(&paths(&[&agent, &person]), "EXE-42-port"),
        Some(person.join(".exec/plans/EXE-42-port"))
    );
}

#[test]
fn equal_edit_times_prefer_the_later_lane_then_the_earlier_checkout() {
    let (first, second) = (checkout(), checkout());
    let same = "2026-10-02T10:00:00Z";
    put(&first, "EXE-1-a", "plan.md", &plan(1, "planned", same));
    put(&second, "EXE-1-a", "plan.md", &plan(1, "approved", same));
    put(&first, "EXE-2-b", "plan.md", &plan(2, "planned", same));
    put(
        &second,
        "EXE-2-b",
        "plan.md",
        &plan(2, "planned", same).replace("Websocket", "Other"),
    );
    for root in [&first, &second] {
        set_modified(root, "EXE-1-a", "plan.md", 5);
        set_modified(root, "EXE-2-b", "plan.md", 5);
    }

    let scan = scan_checkouts(&paths(&[&first, &second]));
    let by_folder = |name: &str| {
        scan.plans
            .iter()
            .find(|p| p.folder == name)
            .map(board_item)
            .unwrap()
    };

    assert_eq!(by_folder("EXE-1-a").lane, "approved");
    assert!(by_folder("EXE-2-b").title.starts_with("Websocket"));
}

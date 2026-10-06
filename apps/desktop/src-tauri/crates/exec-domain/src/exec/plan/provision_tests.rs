//! The committed plan folder: naming, provisioning, and recovery.

use std::fs;
use std::path::Path;

use super::provision::{
    create_exclusive, existing, folder_slug, new_folder_name, provision, PLAN_FILE, REQUEST_FILE,
};
use super::{derive_lane, Meta, PlanDocument, PlanStatus};

fn root() -> tempfile::TempDir {
    tempfile::tempdir().unwrap()
}

fn folder_name(directory: &Path) -> String {
    directory.file_name().unwrap().to_str().unwrap().to_string()
}

fn header(directory: &Path) -> super::PlanHeader {
    let folder = folder_name(directory);
    let text = fs::read_to_string(directory.join(PLAN_FILE)).unwrap();
    match PlanDocument::parse(&folder, PLAN_FILE, &text).unwrap().meta {
        Meta::Plan(header) => header,
        _ => panic!("plan header"),
    }
}

#[test]
fn provisions_a_valid_drafting_plan_in_the_committed_plans_folder() {
    let root = root();
    let folder = new_folder_name(
        root.path(),
        "EXE-42",
        "Websocket port follows the dev server port",
    )
    .unwrap();
    assert_eq!(folder, "EXE-42-websocket-port-follows-the-dev-server");

    let directory = provision(
        root.path(),
        &folder,
        "Websocket port follows the dev server port",
        "Make the websocket port follow the dev server.\nKeep one source.",
    )
    .unwrap();

    assert!(directory.ends_with(format!(".exec/plans/{folder}")));
    let text = fs::read_to_string(directory.join(PLAN_FILE)).unwrap();
    let parsed = PlanDocument::parse(&folder, PLAN_FILE, &text);
    assert_eq!(derive_lane(&parsed), (PlanStatus::Drafting, None));
    let header = header(&directory);
    assert_eq!(header.title, "Websocket port follows the dev server port");
    assert_eq!(
        header.summary,
        "Make the websocket port follow the dev server. Keep one source."
    );
    assert!(header.note.starts_with("> Human approval required"));
    assert!(fs::read_to_string(directory.join(REQUEST_FILE))
        .unwrap()
        .contains("Keep one source."));
}

#[test]
fn a_new_name_never_adopts_a_folder_that_is_already_there() {
    let root = root();
    // Someone else's plan with the same key and the same title.
    fs::create_dir_all(root.path().join(".exec/plans/EXE-7-add-device-flow")).unwrap();
    fs::create_dir_all(root.path().join(".exec/plans/EXE-7-add-device-flow-2")).unwrap();

    let folder = new_folder_name(root.path(), "EXE-7", "Add device flow").unwrap();

    assert_eq!(folder, "EXE-7-add-device-flow-3");
}

#[test]
fn a_suffixed_name_stays_within_the_slug_limit() {
    let root = root();
    let title = "a".repeat(80);
    let first = new_folder_name(root.path(), "EXE-9", &title).unwrap();
    fs::create_dir_all(root.path().join(".exec/plans").join(&first)).unwrap();

    let second = new_folder_name(root.path(), "EXE-9", &title).unwrap();

    assert_eq!(second, format!("EXE-9-{}-2", "a".repeat(38)));
    assert!(super::parse_folder_name(&second).is_ok());
}

#[test]
fn provisioning_again_never_rewrites_agent_or_request_content() {
    let root = root();
    let first = provision(
        root.path(),
        "EXE-7-add-device-flow",
        "Add device flow",
        "Add device flow.",
    )
    .unwrap();
    fs::write(first.join(PLAN_FILE), "# Agent plan\n").unwrap();
    let request = fs::read_to_string(first.join(REQUEST_FILE)).unwrap();

    let again = provision(
        root.path(),
        "EXE-7-add-device-flow",
        "A renamed goal title",
        "A different request.",
    )
    .unwrap();

    assert_eq!(first, again);
    assert_eq!(
        fs::read_to_string(again.join(PLAN_FILE)).unwrap(),
        "# Agent plan\n"
    );
    assert_eq!(
        fs::read_to_string(again.join(REQUEST_FILE)).unwrap(),
        request
    );
    assert_eq!(
        existing(root.path(), "EXE-7-add-device-flow").unwrap(),
        Some(first)
    );
}

#[test]
fn a_half_provisioned_folder_is_completed_not_replaced() {
    let root = root();
    let half = root.path().join(".exec/plans/EXE-3-half");
    fs::create_dir_all(&half).unwrap();
    fs::write(half.join(REQUEST_FILE), "kept\n").unwrap();

    let directory = provision(root.path(), "EXE-3-half", "Something else", "Request.").unwrap();

    assert_eq!(
        fs::read_to_string(directory.join(REQUEST_FILE)).unwrap(),
        "kept\n"
    );
    assert!(directory.join(PLAN_FILE).is_file());
}

#[test]
fn only_valid_folder_names_are_used_and_nothing_reaches_outside_plans() {
    let root = root();
    for bad in ["../../x", "EXE-1/../x", "", "exe-1-a", "EXE-0-a", "EXE-1"] {
        assert!(
            provision(root.path(), bad, "Title", "Request.").is_err(),
            "{bad}"
        );
        assert!(existing(root.path(), bad).is_err(), "{bad}");
    }
    for bad_key in ["../x", "EXE-0", "exe-1"] {
        assert!(
            new_folder_name(root.path(), bad_key, "Title").is_err(),
            "{bad_key}"
        );
    }
    assert!(!root.path().join(".exec/plans").exists());
    assert_eq!(existing(root.path(), "EXE-1-missing").unwrap(), None);
}

#[test]
fn nothing_is_provisioned_for_an_empty_or_oversized_request() {
    let root = root();
    assert!(provision(root.path(), "EXE-1-a", "Title", "  \n").is_err());
    assert!(provision(root.path(), "EXE-1-a", "Title", &"x".repeat(64 * 1024 + 1)).is_err());
    assert!(!root.path().join(".exec/plans").exists());
}

#[test]
fn long_titles_and_requests_still_produce_a_valid_header() {
    let root = root();
    let title = "Ünïcode ".repeat(60);
    let request = format!("{}\n\n\t{}", "r".repeat(300), "tail");
    let folder = new_folder_name(root.path(), "EXE-9", &title).unwrap();
    let directory = provision(root.path(), &folder, &title, &request).unwrap();

    let header = header(&directory);
    assert!(header.title.chars().count() <= 80 && !header.title.is_empty());
    assert_eq!(header.summary.chars().count(), 140);
    assert_eq!(folder, "EXE-9-n-code-n-code-n-code");
}

#[test]
fn folder_slugs_follow_the_rule() {
    assert_eq!(
        folder_slug("Add OAuth device flow to the login screen"),
        "add-oauth-device-flow-to-the"
    );
    assert_eq!(
        folder_slug("  Fix: the (broken) build!! "),
        "fix-the-broken-build"
    );
    assert_eq!(folder_slug("!!!"), "plan");
    assert_eq!(folder_slug(""), "plan");
    let long = folder_slug(
        "supercalifragilisticexpialidocious extraordinarily antidisestablishmentarianism",
    );
    assert!(
        long.len() <= 40 && !long.ends_with('-') && !long.starts_with('-'),
        "{long}"
    );
    assert_eq!(folder_slug("a ".repeat(30).as_str()), "a-a-a-a-a-a");
}

#[cfg(unix)]
#[test]
fn linked_plan_paths_are_refused() {
    use std::os::unix::fs::symlink;

    let root = root();
    let directory = provision(root.path(), "EXE-2-title", "Title", "Request.").unwrap();
    let outside = root.path().join("outside.md");
    fs::write(&outside, "outside").unwrap();
    fs::remove_file(directory.join(PLAN_FILE)).unwrap();
    symlink(&outside, directory.join(PLAN_FILE)).unwrap();
    assert!(existing(root.path(), "EXE-2-title").is_err());
    assert!(provision(root.path(), "EXE-2-title", "Title", "Request.").is_err());

    let other = tempfile::tempdir().unwrap();
    fs::remove_dir_all(root.path().join(".exec/plans")).unwrap();
    symlink(other.path(), root.path().join(".exec/plans")).unwrap();
    assert!(provision(root.path(), "EXE-2-title", "Title", "Request.").is_err());
    assert!(new_folder_name(root.path(), "EXE-2", "Title").is_err());
    assert_eq!(fs::read_dir(other.path()).unwrap().count(), 0);
}

#[test]
fn only_one_chat_can_claim_a_folder() {
    let root = root();
    assert!(create_exclusive(root.path(), "EXE-4-add-oauth").unwrap());
    assert!(!create_exclusive(root.path(), "EXE-4-add-oauth").unwrap());
    assert!(create_exclusive(root.path(), "EXE-5-add-oauth").unwrap());
    assert!(create_exclusive(root.path(), "../x").is_err());
}

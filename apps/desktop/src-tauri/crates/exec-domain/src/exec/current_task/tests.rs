use super::parser::parse_declaration;
use super::storage::{
    prepare_declaration, progress_segments, read_declaration, resolve_current_task_path,
};
use super::types::{CURRENT_TASK_FILE, MAX_DECLARATION_BYTES, MAX_NOTE_SCALARS};
use super::*;
use std::path::{Path, PathBuf};

/// The same layout as `resolve_current_task_path`, without the safety walk.
/// Only tests may use it, and only to place a file before the directory
/// exists; production code must never build this path lexically.
fn current_task_path(root: &Path, slug: &str) -> PathBuf {
    progress_segments(slug)
        .iter()
        .fold(root.to_path_buf(), |path, segment| path.join(segment))
        .join(CURRENT_TASK_FILE)
}

fn parse(text: &str) -> Result<(String, DeclaredStatus, Option<String>), &'static str> {
    parse_declaration(text.as_bytes())
}

#[test]
fn a_complete_declaration_is_accepted() {
    let (id, status, note) = parse("<!-- exec:task=T3 -->\nStatus: working\n").unwrap();
    assert_eq!(id, "T3");
    assert_eq!(status, DeclaredStatus::Working);
    assert_eq!(note, None);
}

#[test]
fn blocked_carries_its_note() {
    let (id, status, note) =
        parse("<!-- exec:task=V1 -->\nStatus: blocked\nNote: needs API credentials\n").unwrap();
    assert_eq!(id, "V1");
    assert_eq!(status, DeclaredStatus::Blocked);
    assert_eq!(note.as_deref(), Some("needs API credentials"));
}

#[test]
fn field_names_and_status_values_are_case_insensitive() {
    let (_, status, _) = parse("<!-- exec:task=T1 -->\nSTATUS:  Working  \n").unwrap();
    assert_eq!(status, DeclaredStatus::Working);
}

#[test]
fn carriage_returns_do_not_break_a_windows_written_file() {
    let (id, status, _) = parse("<!-- exec:task=T2 -->\r\nStatus: working\r\n").unwrap();
    assert_eq!(id, "T2");
    assert_eq!(status, DeclaredStatus::Working);
}

#[test]
fn a_missing_marker_is_rejected_rather_than_guessed() {
    assert_eq!(parse("Status: working\n"), Err("no_task_marker"));
}

#[test]
fn a_marker_without_a_status_is_rejected() {
    assert_eq!(parse("<!-- exec:task=T3 -->\n"), Err("no_status"));
}

#[test]
fn an_unknown_status_never_becomes_working() {
    assert_eq!(
        parse("<!-- exec:task=T3 -->\nStatus: thinking\n"),
        Err("unknown_status")
    );
    assert_eq!(
        parse("<!-- exec:task=T3 -->\nStatus: done\n"),
        Err("unknown_status")
    );
}

/// The invariant that matters is not *which* reason a torn write produces,
/// it is that no prefix cutting into the marker or the status value is ever
/// accepted.
///
/// A prefix that stops exactly at the end of `Status: working` *is* accepted,
/// and that is deliberate. Requiring a terminating newline would turn a
/// well-formed file written without one into a permanent silent failure,
/// which is a far worse outcome than one stale tick. Agents are told to
/// replace the file atomically, so a real torn read should not occur at all.
#[test]
fn no_prefix_that_cuts_the_marker_or_status_is_accepted() {
    let complete = "<!-- exec:task=T3 -->\nStatus: working\n";
    let meaningful = complete.trim_end().len();
    for end in 0..meaningful {
        assert!(
            parse(&complete[..end]).is_err(),
            "a torn write was accepted: {:?}",
            &complete[..end]
        );
    }
    assert!(parse(complete).is_ok());
}

#[test]
fn invalid_utf8_is_rejected_without_panicking() {
    assert_eq!(parse_declaration(&[0xff, 0xfe, 0x00]), Err("not_text"));
}

#[test]
fn a_declaration_the_agent_did_not_write_correctly_is_rejected_not_repaired() {
    // Truncating or scrubbing would hand the person a value the agent never
    // wrote. Rejecting keeps the last understood state and lets the next
    // write correct it.
    let long = "x".repeat(MAX_NOTE_SCALARS + 1);
    assert_eq!(
        parse(&format!(
            "<!-- exec:task=T3 -->\nStatus: working\nNote: {long}\n"
        )),
        Err("note_too_long")
    );
    assert_eq!(
        parse("<!-- exec:task=T3 -->\nStatus: working\nNote: a\u{7}b\n"),
        Err("note_has_control_characters")
    );
}

#[test]
fn a_note_of_exactly_the_cap_is_still_accepted() {
    let exact = "x".repeat(MAX_NOTE_SCALARS);
    let (_, _, note) = parse(&format!(
        "<!-- exec:task=T3 -->\nStatus: working\nNote: {exact}\n"
    ))
    .unwrap();
    assert_eq!(note.unwrap().chars().count(), MAX_NOTE_SCALARS);
}

#[test]
fn a_fenced_document_is_still_understood() {
    // Agents wrap things in code fences. Extra lines are noise, not
    // ambiguity, so they are ignored rather than rejected.
    let (id, status, _) = parse("```\n<!-- exec:task=T3 -->\nStatus: working\n```\n").unwrap();
    assert_eq!(id, "T3");
    assert_eq!(status, DeclaredStatus::Working);
}

#[test]
fn a_task_id_must_come_from_the_exact_exec_marker_not_arbitrary_prose() {
    assert_eq!(
        parse("Status: working\nNote: do not use exec:task=T3 here\n"),
        Err("no_task_marker")
    );
}

#[test]
fn duplicate_identity_or_state_fields_are_rejected_as_ambiguous() {
    assert!(parse("<!-- exec:task=T3 -->\n<!-- exec:task=T4 -->\nStatus: working\n").is_err());
    assert!(parse("<!-- exec:task=T3 -->\nStatus: blocked\nStatus: working\n").is_err());
    assert!(parse("<!-- exec:task=T3 -->\nStatus: blocked\nNote: first\nNote: second\n").is_err());
}

#[test]
fn an_oversized_or_control_bearing_note_rejects_the_declaration() {
    let long = "x".repeat(MAX_NOTE_SCALARS + 1);
    assert!(parse(&format!(
        "<!-- exec:task=T3 -->\nStatus: blocked\nNote: {long}\n"
    ))
    .is_err());
    assert!(parse("<!-- exec:task=T3 -->\nStatus: blocked\nNote: a\u{7}b\n").is_err());
}

/// Removes itself even when the test fails, so a failing run does not leave
/// worktrees behind in the temp directory.
struct TemporaryRoot(PathBuf);
impl TemporaryRoot {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("exec-current-task-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
    fn path(&self) -> &Path {
        &self.0
    }
    fn write_declaration(&self, slug: &str, contents: &str) {
        let path = current_task_path(self.path(), slug);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
    }
}
impl Drop for TemporaryRoot {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn a_prepared_but_unwritten_file_reads_as_no_choice_yet() {
    let root = TemporaryRoot::new();
    root.write_declaration("demo", "\n  \n");
    assert_eq!(
        read_declaration(root.path(), "demo"),
        CurrentTaskRead::absent()
    );
}

#[test]
fn an_absent_file_is_not_an_error_and_carries_no_reason() {
    let root = TemporaryRoot::new();
    assert_eq!(
        read_declaration(root.path(), "demo"),
        CurrentTaskRead::absent()
    );
}

#[test]
fn an_oversized_file_is_rejected_and_keeps_a_reason_for_the_caller() {
    let root = TemporaryRoot::new();
    root.write_declaration("demo", &"x".repeat(MAX_DECLARATION_BYTES as usize + 1));
    let read = read_declaration(root.path(), "demo");
    assert_eq!(read.declaration, None);
    assert_eq!(read.reason, Some("not_bounded_file"));
}

#[test]
fn a_valid_file_round_trips_through_disk_with_a_digest() {
    let root = TemporaryRoot::new();
    root.write_declaration("demo", "<!-- exec:task=T3 -->\nStatus: working\n");
    let declaration = read_declaration(root.path(), "demo").declaration.unwrap();
    assert_eq!(declaration.exec_task_id, "T3");
    assert_eq!(declaration.status, DeclaredStatus::Working);
    assert_eq!(declaration.digest.len(), 64);
}

#[test]
fn preparing_clears_a_previous_runs_choice_and_ignores_the_path() {
    let root = TemporaryRoot::new();
    root.write_declaration("demo", "<!-- exec:task=T9 -->\nStatus: working\n");

    prepare_declaration(root.path(), "demo").unwrap();

    assert_eq!(
        read_declaration(root.path(), "demo"),
        CurrentTaskRead::absent()
    );
    let ignore = std::fs::read_to_string(root.path().join(".exec").join(".gitignore")).unwrap();
    assert!(ignore.lines().any(|l| l.trim() == CURRENT_TASK_IGNORE_RULE));
}

#[test]
fn preparing_twice_leaves_exactly_one_ignore_rule() {
    let root = TemporaryRoot::new();
    prepare_declaration(root.path(), "demo").unwrap();
    prepare_declaration(root.path(), "demo").unwrap();
    let ignore = std::fs::read_to_string(root.path().join(".exec").join(".gitignore")).unwrap();
    assert_eq!(
        ignore
            .lines()
            .filter(|l| l.trim() == CURRENT_TASK_IGNORE_RULE)
            .count(),
        1
    );
}

#[test]
fn the_layout_matches_the_path_the_prompt_gives_the_agent() {
    // `planCurrentTaskPath` in plan-run.ts composes this same string. If the
    // two drift, the agent writes somewhere nothing reads.
    assert_eq!(
        current_task_path(Path::new("/repo"), "my-plan"),
        Path::new("/repo/.exec/plans/my-plan/progress/current-task")
    );
}

#[test]
fn the_safe_resolver_lands_on_exactly_that_path() {
    let root = TemporaryRoot::new();
    let resolved = resolve_current_task_path(root.path(), "demo", true).unwrap();
    // Canonicalised, so compare against the canonical root rather than the
    // symlinked temp directory macOS hands out.
    let expected = current_task_path(&std::fs::canonicalize(root.path()).unwrap(), "demo");
    assert_eq!(resolved, expected);
}

#[cfg(unix)]
#[test]
fn preparing_refuses_a_symlinked_progress_parent_instead_of_writing_outside_the_worktree() {
    use std::os::unix::fs::symlink;

    let root = TemporaryRoot::new();
    let outside = TemporaryRoot::new();
    let plan_dir = root.path().join(".exec").join("plans").join("demo");
    std::fs::create_dir_all(&plan_dir).unwrap();
    symlink(outside.path(), plan_dir.join("progress")).unwrap();

    assert!(prepare_declaration(root.path(), "demo").is_err());
    assert!(!outside.path().join("current-task").exists());
}

#[cfg(unix)]
#[test]
fn preparing_refuses_a_symlinked_exec_root_before_writing_the_ignore_file() {
    use std::os::unix::fs::symlink;

    let root = TemporaryRoot::new();
    let outside = TemporaryRoot::new();
    symlink(outside.path(), root.path().join(".exec")).unwrap();

    assert!(prepare_declaration(root.path(), "demo").is_err());
    assert!(
        !outside.path().join(".gitignore").exists(),
        "preparation must not write outside the registered worktree"
    );
}

#[cfg(unix)]
#[test]
fn a_symlinked_exec_root_stops_a_read_before_it_leaves_the_worktree() {
    use std::os::unix::fs::symlink;

    let root = TemporaryRoot::new();
    let outside = TemporaryRoot::new();
    let progress = outside.path().join("plans").join("demo").join("progress");
    std::fs::create_dir_all(&progress).unwrap();
    std::fs::write(
        progress.join("current-task"),
        "<!-- exec:task=T9 -->\nStatus: working\n",
    )
    .unwrap();
    symlink(outside.path(), root.path().join(".exec")).unwrap();

    let read = read_declaration(root.path(), "demo");
    assert_eq!(read.declaration, None);
    assert_eq!(read.reason, Some("unsafe_location"));
}

#[cfg(unix)]
#[test]
fn reading_through_a_symlinked_parent_is_refused_rather_than_followed() {
    use std::os::unix::fs::symlink;

    let root = TemporaryRoot::new();
    let outside = TemporaryRoot::new();
    let plan_dir = root.path().join(".exec").join("plans").join("demo");
    std::fs::create_dir_all(&plan_dir).unwrap();
    std::fs::write(
        outside.path().join("current-task"),
        "<!-- exec:task=T9 -->\nStatus: working\n",
    )
    .unwrap();
    symlink(outside.path(), plan_dir.join("progress")).unwrap();

    let read = read_declaration(root.path(), "demo");
    assert_eq!(
        read.declaration, None,
        "a task outside the worktree is not this plan's"
    );
    assert_eq!(read.reason, Some("unsafe_location"));
}

#[cfg(unix)]
#[test]
fn a_symlinked_declaration_file_is_never_followed() {
    use std::os::unix::fs::symlink;

    let root = TemporaryRoot::new();
    let outside = TemporaryRoot::new();
    let elsewhere = outside.path().join("elsewhere");
    std::fs::write(&elsewhere, "<!-- exec:task=T9 -->\nStatus: working\n").unwrap();
    let path = current_task_path(root.path(), "demo");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    symlink(&elsewhere, &path).unwrap();

    let read = read_declaration(root.path(), "demo");
    assert_eq!(read.declaration, None);
    assert_eq!(read.reason, Some("not_bounded_file"));
}

#[test]
fn reading_a_plan_that_has_never_run_creates_nothing_on_disk() {
    let root = TemporaryRoot::new();
    assert_eq!(
        read_declaration(root.path(), "demo"),
        CurrentTaskRead::absent()
    );
    assert!(
        !root.path().join(".exec").exists(),
        "a read must never scaffold a tree for a plan that has not run"
    );
}

//! The agent's current-task declaration.
//!
//! An implementing agent is handed a whole confirmed plan and asked to work
//! through it. Nothing in that loop records *which* item it chose, so the
//! interface cannot honestly name a task. This module owns the one durable fact
//! that closes the gap: a bounded file the agent rewrites when it starts a task.
//!
//! Three deliberate constraints shape it.
//!
//! It is **untracked**. Task completion lives in `progress/tasks/`, which is
//! tracked on purpose, but a transient "I am on T3" would then sit in the
//! person's Changes tab for the whole run. So this gets its own ignored path.
//!
//! It is **plain**, not JSON. The repository already teaches every harness one
//! agent-file idiom: a `<!-- exec:task=<id> -->` marker in Markdown. A second
//! format would mean a second parser and a second thing to explain in the
//! prompt.
//!
//! It is **untrusted**. The agent writes it, so it is parsed with a hard size
//! cap applied before the read completes, and a malformed document never
//! replaces the last thing we successfully understood.
//!
//! Note that this file only ever answers "which task is the agent on". Whether
//! that task is *done* is settled elsewhere, by the existing checkbox plus
//! evidence rule, and nothing here can influence it.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;

use super::{
    auth_error, digest_hex, disk_error, ensure_ignore_rule, invalid_request, read_bounded,
    registered_root, replace_file_atomic, resolve_exec_directory, valid_slug,
};
use crate::auth::AuthService;
use crate::reliability::ServiceError;
use crate::store::Store;

/// Keep the declaration out of Git status and code review. Unlike task progress
/// files, this is ephemeral run state and never project data.
pub(super) const CURRENT_TASK_IGNORE_RULE: &str = "plans/*/progress/current-task";

/// Two kilobytes is far more than a marker, a status, and one short note, and
/// small enough that a runaway agent cannot make this read expensive.
const MAX_DECLARATION_BYTES: u64 = 2 * 1024;

/// A note is orientation, not documentation. Anything longer belongs in the
/// plan itself.
const MAX_NOTE_SCALARS: usize = 240;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DeclaredStatus {
    Working,
    Blocked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrentTaskDeclaration {
    pub exec_task_id: String,
    pub status: DeclaredStatus,
    pub note: Option<String>,
    /// Lets a caller tell "unchanged" from "rewritten with the same meaning"
    /// without holding the bytes.
    pub digest: String,
}

/// The result of one read.
///
/// Three outcomes matter to the interface and they are not interchangeable.
/// A declaration means name the task. No declaration and no reason means the
/// agent has not chosen yet, which is honest preparation. No declaration *with*
/// a reason means disk is currently unreadable or malformed, and the caller must
/// keep showing whatever it last understood rather than blanking.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrentTaskRead {
    pub declaration: Option<CurrentTaskDeclaration>,
    /// A stable reason code. Never file content, never plan text.
    pub reason: Option<&'static str>,
}

impl CurrentTaskRead {
    fn absent() -> Self {
        Self {
            declaration: None,
            reason: None,
        }
    }
    fn rejected(reason: &'static str) -> Self {
        Self {
            declaration: None,
            reason: Some(reason),
        }
    }
}

/// The declaration's file name inside the plan's progress directory.
const CURRENT_TASK_FILE: &str = "current-task";

/// The directory that holds the declaration, as segments under a worktree root.
///
/// One definition, used both to build the path and to walk it safely, so the two
/// can never describe different places.
fn progress_segments(slug: &str) -> [&str; 4] {
    [".exec", "plans", slug, "progress"]
}

/// Resolve the declaration file, refusing to leave the worktree on the way.
///
/// The path was previously assembled lexically, which meant a symlink at any
/// level - `.exec/plans/<slug>/progress` pointing somewhere else, say - would be
/// followed by the write. Walking it component by component and rejecting a
/// symlink at each level makes escaping the worktree impossible rather than
/// merely unlikely, and matches how implementation snapshots already resolve.
///
/// `create` is false for reads, so a missing directory surfaces as `NotFound`
/// instead of quietly materialising a tree for a plan that has never run.
fn resolve_current_task_path(root: &Path, slug: &str, create: bool) -> io::Result<PathBuf> {
    let directory = resolve_exec_directory(
        root,
        &progress_segments(slug),
        create,
        "the plan progress location is not a directory inside the worktree",
    )?;
    Ok(directory.join(CURRENT_TASK_FILE))
}

/// Whether a note is usable exactly as written.
///
/// The declaration is a machine-written control document with a contract stated
/// in the prompt, so a note that breaks the contract means the agent did not
/// follow it. Silently truncating or scrubbing would hide that and hand the
/// person a value the agent never wrote. Rejecting keeps the last understood
/// state, records a reason, and lets the next write correct it.
fn valid_note(raw: &str) -> Result<Option<String>, &'static str> {
    if raw.is_empty() {
        return Ok(None);
    }
    if raw.chars().any(|c| c.is_control()) {
        return Err("note_has_control_characters");
    }
    if raw.chars().count() > MAX_NOTE_SCALARS {
        return Err("note_too_long");
    }
    Ok(Some(raw.to_string()))
}

/// The exact marker line, and nothing that merely resembles one.
///
/// `extract_exec_task_id` finds `exec:task=` anywhere in a line, which is right
/// for a task progress file where the marker is embedded in a checklist item. It
/// is wrong here: prose such as `Note: do not use exec:task=T3` would become an
/// explicit declaration of T3, and nothing the agent wrote in passing may ever
/// be read as a claim.
fn marker_task_id(line: &str) -> Option<String> {
    let inner = line.strip_prefix("<!--")?.strip_suffix("-->")?.trim();
    let id = inner.strip_prefix("exec:task=")?;
    let valid = !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-');
    valid.then(|| id.to_string())
}

/// Parse one declaration. Returns a stable reason code rather than an error
/// type, because every caller does the same thing with a rejection: keep the
/// last valid state and record why.
///
/// Accepted shape, in any line order:
///
/// ```text
/// <!-- exec:task=T3 -->
/// Status: working
/// Note: waiting on the API credentials
/// ```
///
/// Strict where ambiguity would produce a wrong answer - a repeated marker,
/// status, or note is rejected rather than resolved by a tie-break nobody
/// specified - and tolerant where extra text only adds noise, so an agent that
/// wraps the document in a code fence still gets understood.
fn parse_declaration(
    bytes: &[u8],
) -> Result<(String, DeclaredStatus, Option<String>), &'static str> {
    if bytes.is_empty() {
        return Err("empty");
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "not_text")?;

    let mut exec_task_id: Option<String> = None;
    let mut status: Option<DeclaredStatus> = None;
    let mut note: Option<String> = None;

    for line in text.lines() {
        let line = line.trim();
        if let Some(id) = marker_task_id(line) {
            if exec_task_id.is_some() {
                return Err("duplicate_task_marker");
            }
            exec_task_id = Some(id);
            continue;
        }
        if let Some(value) = strip_field(line, "status") {
            if status.is_some() {
                return Err("duplicate_status");
            }
            status = Some(match value.to_ascii_lowercase().as_str() {
                "working" => DeclaredStatus::Working,
                "blocked" => DeclaredStatus::Blocked,
                _ => return Err("unknown_status"),
            });
            continue;
        }
        if let Some(value) = strip_field(line, "note") {
            if note.is_some() {
                return Err("duplicate_note");
            }
            note = valid_note(value)?;
            // A `Note:` line that carried nothing still counts as written, so a
            // second one is still a duplicate.
            if note.is_none() {
                note = Some(String::new());
            }
        }
    }

    let Some(exec_task_id) = exec_task_id else {
        return Err("no_task_marker");
    };
    let Some(status) = status else {
        return Err("no_status");
    };
    Ok((exec_task_id, status, note.filter(|value| !value.is_empty())))
}

/// Match `Field: value` case-insensitively without allocating for every line.
fn strip_field<'a>(line: &'a str, field: &str) -> Option<&'a str> {
    let (head, tail) = line.split_once(':')?;
    head.trim().eq_ignore_ascii_case(field).then(|| tail.trim())
}

fn read_declaration(root: &Path, slug: &str) -> CurrentTaskRead {
    let path = match resolve_current_task_path(root, slug, false) {
        Ok(path) => path,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return CurrentTaskRead::absent(),
        Err(_) => return CurrentTaskRead::rejected("unsafe_location"),
    };
    let bytes = match read_bounded(&path, MAX_DECLARATION_BYTES) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return CurrentTaskRead::absent(),
        // `read_bounded` collapses oversize, symlink, non-regular, and an
        // identity change between stat and open into one kind. All of them mean
        // the same thing here: not something we will trust.
        Err(error) if error.kind() == io::ErrorKind::InvalidData => {
            return CurrentTaskRead::rejected("not_bounded_file")
        }
        Err(_) => return CurrentTaskRead::rejected("unreadable"),
    };

    // Preparation writes the file empty on purpose, so "exists but says nothing"
    // is the normal starting state, not a malformed document.
    if bytes.iter().all(|b| b.is_ascii_whitespace()) {
        return CurrentTaskRead::absent();
    }

    match parse_declaration(&bytes) {
        Ok((exec_task_id, status, note)) => CurrentTaskRead {
            declaration: Some(CurrentTaskDeclaration {
                exec_task_id,
                status,
                note,
                digest: digest_hex(&bytes),
            }),
            reason: None,
        },
        Err(reason) => CurrentTaskRead::rejected(reason),
    }
}

/// Open a run: clear any previous declaration and make sure the path is ignored.
///
/// Clearing matters. A worktree is reused across runs, and inheriting the last
/// run's task would attribute someone else's work to a fresh agent. A failure
/// here fails admission, because the alternatives are worse: showing one agent's
/// task against another's work, or telling an agent to write a file whose ignore
/// rule was never installed and which would then land in the person's commit.
fn prepare_declaration(root: &Path, slug: &str) -> Result<(), ServiceError> {
    ensure_ignore_rule(root, CURRENT_TASK_IGNORE_RULE).map_err(|_| disk_error())?;
    let path = resolve_current_task_path(root, slug, true).map_err(|_| disk_error())?;
    replace_file_atomic(&path, b"").map_err(|_| disk_error())
}

// --- commands ----------------------------------------------------------------

/// Called once during plan implementation admission, before the first prompt.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_prepare_current_task(
    slug: String,
    worktree_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    if !valid_slug(&slug) {
        return Err(invalid_request());
    }
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    tauri::async_runtime::spawn_blocking(move || prepare_declaration(&root, &slug))
        .await
        .map_err(|_| ServiceError::internal())?
}

/// Read the current declaration. Cheap enough to poll, and it never blocks the
/// caller's thread: like every other disk read here it runs on the blocking pool.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_read_current_task(
    slug: String,
    worktree_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<CurrentTaskRead, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    if !valid_slug(&slug) {
        return Err(invalid_request());
    }
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    tauri::async_runtime::spawn_blocking(move || read_declaration(&root, &slug))
        .await
        .map_err(|_| ServiceError::internal())
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert!(
            parse("<!-- exec:task=T3 -->\nStatus: blocked\nNote: first\nNote: second\n").is_err()
        );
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
            let path = std::env::temp_dir()
                .join(format!("exec-current-task-test-{}", uuid::Uuid::new_v4()));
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
}

//! The Run report: what a person reads to find out what a Run did.
//!
//! In this release a Run prepares an isolated workspace and stops, so the report
//! says exactly that. It does not claim work was done, verified, reviewed, or
//! published, because a report is the one artifact a person will trust without
//! checking, and the first time it overstates is the last time it is useful.
//!
//! The file lives in the Run's worktree at `.exec/loops/<loop>/runs/<run>/report.md`
//! and is meant to be committed. That placement is doing three jobs at once: a
//! teammate gets the report with an ordinary pull instead of a separate
//! publishing mechanism, a later Run of the same Loop can read what the previous
//! one concluded, and a coding agent working in the repository finds it beside
//! the rest of `.exec` rather than somewhere only Exec knows about.
//!
//! Because the path is repository-relative it resolves without translation in
//! two places: the worktree that produced it, and any clone that has pulled the
//! commit.
//!
//! Writing is atomic and idempotent: the path comes from validated ids, the
//! timestamp was fixed on the Run row before any filesystem work, and a retry
//! therefore produces byte-identical content at the same path.

use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::store::loops::ReportRecord;

/// The database refuses anything larger, and the content below is far smaller;
/// the bound exists so a future template cannot quietly grow past it.
pub(crate) const MAX_REPORT_BYTES: usize = 64 * 1024;

/// The part of a repository that belongs to Exec's reports.
///
/// Named once because two decisions depend on it: where a report is written,
/// and which leftover files a later Run of the same Loop may overwrite. Content
/// outside this prefix is somebody else's, always.
pub(crate) const EXEC_REPORT_PREFIX: &str = ".exec/loops/";

/// Where one Run's report lives, relative to the repository root.
///
/// Every component is a validated id, never user text: a Loop called `../../etc`
/// must not be able to address anything outside its own directory.
pub(crate) fn relative_path(loop_id: &str, run_id: &str) -> String {
    format!(
        "{EXEC_REPORT_PREFIX}{}/runs/{}/report.md",
        safe_component(loop_id),
        safe_component(run_id)
    )
}

/// Reduce an identifier to something that cannot traverse or escape.
fn safe_component(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '-'
            }
        })
        .collect();
    // A dot cannot survive the mapping above, so `..` becomes `--` and no
    // component can ever mean "the parent directory".
    if cleaned.is_empty() {
        "item".to_string()
    } else {
        cleaned
    }
}

/// Resolve a repository-relative report path inside one root, refusing anything
/// that escapes it *lexically*.
///
/// The root is either the Run's own worktree or a teammate's clone. Both are
/// directories Exec was pointed at deliberately; neither is a place to follow a
/// `..` out of.
///
/// Lexical safety is not enough on its own. A repository is content somebody
/// else may have written, and `.exec` in it can be a symbolic link to anywhere
/// on the Mac. Every caller that actually touches the filesystem therefore goes
/// through [`write`] or [`read`], which walk the path one component at a time
/// and refuse to follow a link. This function stays for path arithmetic and for
/// tests, and is deliberately not a permission to open what it returns.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn absolute_path(root: &Path, relative: &str) -> Option<PathBuf> {
    let mut path = root.to_path_buf();
    for component in split_components(relative)? {
        path.push(component);
    }
    Some(path)
}

/// Break a repository-relative path into components, refusing anything that is
/// not a plain descent from the root.
fn split_components(relative: &str) -> Option<Vec<&str>> {
    if relative.starts_with('/') || relative.starts_with('\\') {
        return None;
    }
    let mut components = Vec::new();
    for component in relative.split('/') {
        if component.is_empty()
            || component == "."
            || component == ".."
            || component.contains('\\')
            || component.contains('\0')
        {
            return None;
        }
        components.push(component);
    }
    if components.is_empty() {
        return None;
    }
    Some(components)
}

fn refuse(message: &'static str) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidInput, message)
}

/// Walk to the directory the report lives in, holding each step open.
///
/// `create` is what separates writing from reading. Writing is allowed to create
/// the `.exec/loops/<loop>/runs/<run>` chain inside the Run's own worktree;
/// reading never creates anything, because a read that materializes directories
/// in somebody's repository is a write with a friendly name.
///
/// Each step returns a handle to the directory it opened, and the next step is
/// taken *from that handle*. Nothing below the root is ever resolved by path
/// again, which is what makes the walk immune to a component being swapped for
/// a link after it was checked. Checking a path and then re-opening it is two
/// different questions about two possibly different directories.
fn descend(root: &Path, components: &[&str], create: bool) -> std::io::Result<safe_fs::Dir> {
    let mut directory = safe_fs::Dir::open(root)?;
    for component in components {
        directory = directory.child(component, create)?;
    }
    Ok(directory)
}

/// Filesystem access that cannot be redirected between the check and the use.
///
/// A Run's worktree is a checkout of a repository other people write to, and a
/// coding agent, a build, or a person may be working in it at the same moment.
/// So every operation here is relative to a directory *handle*, never to a
/// path: `openat`, `mkdirat`, `renameat`, `unlinkat`, each refusing to follow a
/// symbolic link. Once a handle is held it refers to one directory for as long
/// as it is open, whatever happens to the name it was opened by.
#[cfg(unix)]
mod safe_fs {
    use std::ffi::CString;
    use std::fs::File;
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::path::Path;

    use super::refuse;

    pub(super) struct Dir(OwnedFd);

    fn component(name: &str) -> io::Result<CString> {
        CString::new(name).map_err(|_| refuse("a report path component contains a zero byte"))
    }

    fn last_error() -> io::Error {
        io::Error::last_os_error()
    }

    /// A component that exists but is a link, or is not a directory, is a
    /// refusal rather than a system error: the caller turns it into something a
    /// person can read, and the distinction matters for the tests.
    fn classify(error: io::Error, link: &'static str, kind: &'static str) -> io::Error {
        match error.raw_os_error() {
            Some(libc::ELOOP) => refuse(link),
            Some(libc::ENOTDIR) => refuse(kind),
            _ => error,
        }
    }

    impl Dir {
        /// Open the root. The root is a directory Exec chose - a Run's own
        /// worktree, or a clone a person pointed at - so it is resolved by
        /// path. Everything below it is not.
        pub(super) fn open(path: &Path) -> io::Result<Self> {
            use std::os::unix::ffi::OsStrExt;
            let raw = CString::new(path.as_os_str().as_bytes())
                .map_err(|_| refuse("the report root contains a zero byte"))?;
            let descriptor = unsafe {
                libc::open(
                    raw.as_ptr(),
                    libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC,
                )
            };
            if descriptor < 0 {
                return Err(classify(
                    last_error(),
                    "the report root is a link",
                    "the report root is not a directory",
                ));
            }
            Ok(Self(unsafe { OwnedFd::from_raw_fd(descriptor) }))
        }

        pub(super) fn child(&self, name: &str, create: bool) -> io::Result<Self> {
            let name = component(name)?;
            match self.open_child(&name) {
                Ok(directory) => Ok(directory),
                Err(error) if error.kind() == io::ErrorKind::NotFound && create => {
                    if unsafe { libc::mkdirat(self.0.as_raw_fd(), name.as_ptr(), 0o700) } < 0 {
                        let error = last_error();
                        // Another attempt for the same Run got there first.
                        // Opening it below re-asks every question, so the race
                        // is settled by the open and not by trust.
                        if error.kind() != io::ErrorKind::AlreadyExists {
                            return Err(error);
                        }
                    }
                    self.open_child(&name)
                }
                Err(error) => Err(error),
            }
        }

        fn open_child(&self, name: &CString) -> io::Result<Self> {
            let descriptor = unsafe {
                libc::openat(
                    self.0.as_raw_fd(),
                    name.as_ptr(),
                    libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                )
            };
            if descriptor < 0 {
                return Err(classify(
                    last_error(),
                    "a report path component is a link",
                    "a report path component is not a directory",
                ));
            }
            Ok(Self(unsafe { OwnedFd::from_raw_fd(descriptor) }))
        }

        pub(super) fn open_file(&self, name: &str) -> io::Result<File> {
            let name = component(name)?;
            let descriptor = unsafe {
                libc::openat(
                    self.0.as_raw_fd(),
                    name.as_ptr(),
                    libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                )
            };
            if descriptor < 0 {
                return Err(classify(
                    last_error(),
                    "the report is a link",
                    "the report is not a file",
                ));
            }
            Ok(unsafe { File::from_raw_fd(descriptor) })
        }

        /// Write the report so a reader sees either the previous content or the
        /// complete new content, never a prefix.
        ///
        /// `renameat` does not follow a link at the destination - it replaces
        /// the link itself - so the destination cannot redirect this write
        /// anywhere. The check below is therefore not a safety gate but a
        /// refusal to quietly clobber something that is not a report.
        pub(super) fn write_atomic(&self, name: &str, contents: &[u8]) -> io::Result<()> {
            use std::io::Write;
            let destination = component(name)?;
            let mut status = unsafe { std::mem::zeroed::<libc::stat>() };
            let known = unsafe {
                libc::fstatat(
                    self.0.as_raw_fd(),
                    destination.as_ptr(),
                    &mut status,
                    libc::AT_SYMLINK_NOFOLLOW,
                )
            } == 0;
            if known {
                match status.st_mode & libc::S_IFMT {
                    libc::S_IFLNK => return Err(refuse("the report path is a link")),
                    libc::S_IFDIR => return Err(refuse("the report path is a directory")),
                    _ => {}
                }
            }
            let staging = component(&format!(".report-{}.tmp", uuid::Uuid::new_v4()))?;
            let descriptor = unsafe {
                libc::openat(
                    self.0.as_raw_fd(),
                    staging.as_ptr(),
                    libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_CLOEXEC,
                    0o600,
                )
            };
            if descriptor < 0 {
                return Err(last_error());
            }
            let mut file = unsafe { File::from_raw_fd(descriptor) };
            let result = (|| -> io::Result<()> {
                file.write_all(contents)?;
                file.sync_all()?;
                if unsafe {
                    libc::renameat(
                        self.0.as_raw_fd(),
                        staging.as_ptr(),
                        self.0.as_raw_fd(),
                        destination.as_ptr(),
                    )
                } < 0
                {
                    return Err(last_error());
                }
                // Durable before success is reported: a rename that is still
                // only in the directory cache is a report that vanishes on
                // power loss.
                if unsafe { libc::fsync(self.0.as_raw_fd()) } < 0 {
                    return Err(last_error());
                }
                Ok(())
            })();
            if result.is_err() {
                unsafe { libc::unlinkat(self.0.as_raw_fd(), staging.as_ptr(), 0) };
            }
            result
        }
    }
}

/// The same contract where `openat` does not exist.
///
/// Windows has no descriptor-relative traversal in the standard library, so
/// this walks by path and refuses reparse points at every component. That is
/// weaker: a component swapped between the check and the use is not detected.
/// It is stated plainly rather than hidden, and the desktop app's Loops run on
/// macOS today.
#[cfg(not(unix))]
mod safe_fs {
    use std::fs::File;
    use std::io;
    use std::path::{Path, PathBuf};

    use super::refuse;

    pub(super) struct Dir(PathBuf);

    impl Dir {
        pub(super) fn open(path: &Path) -> io::Result<Self> {
            let metadata = std::fs::symlink_metadata(path)?;
            if metadata.file_type().is_symlink() {
                return Err(refuse("the report root is a link"));
            }
            if !metadata.is_dir() {
                return Err(refuse("the report root is not a directory"));
            }
            Ok(Self(path.to_path_buf()))
        }

        pub(super) fn child(&self, name: &str, create: bool) -> io::Result<Self> {
            let path = self.0.join(name);
            match std::fs::symlink_metadata(&path) {
                Ok(metadata) if metadata.file_type().is_symlink() => {
                    Err(refuse("a report path component is a link"))
                }
                Ok(metadata) if metadata.is_dir() => Ok(Self(path)),
                Ok(_) => Err(refuse("a report path component is not a directory")),
                Err(error) if error.kind() == io::ErrorKind::NotFound && create => {
                    match std::fs::create_dir(&path) {
                        Ok(()) => Ok(Self(path)),
                        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                            Self::open(&path)
                        }
                        Err(error) => Err(error),
                    }
                }
                Err(error) => Err(error),
            }
        }

        pub(super) fn open_file(&self, name: &str) -> io::Result<File> {
            let path = self.0.join(name);
            let metadata = std::fs::symlink_metadata(&path)?;
            if metadata.file_type().is_symlink() {
                return Err(refuse("the report is a link"));
            }
            File::open(path)
        }

        pub(super) fn write_atomic(&self, name: &str, contents: &[u8]) -> io::Result<()> {
            use std::io::Write;
            let path = self.0.join(name);
            match std::fs::symlink_metadata(&path) {
                Ok(metadata) if metadata.file_type().is_symlink() => {
                    return Err(refuse("the report path is a link"))
                }
                Ok(metadata) if metadata.is_dir() => {
                    return Err(refuse("the report path is a directory"))
                }
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
            let temporary = self.0.join(format!(".report-{}.tmp", uuid::Uuid::new_v4()));
            let result = (|| -> io::Result<()> {
                let mut file = File::create(&temporary)?;
                file.write_all(contents)?;
                file.sync_all()?;
                std::fs::rename(&temporary, &path)
            })();
            if result.is_err() {
                let _ = std::fs::remove_file(&temporary);
            }
            result
        }
    }
}

/// Read one Run's report from inside a root, bounded.
///
/// The writer bounds what Exec produces, but the file lives in a repository
/// anybody may commit to, so the reader bounds again. A report larger than the
/// bound is refused rather than streamed into memory: the caller turns that into
/// a state a person can see.
pub(crate) fn read(root: &Path, relative: &str) -> Result<String, std::io::Error> {
    use std::io::Read;
    let components = split_components(relative).ok_or_else(|| refuse("invalid report path"))?;
    let (name, parents) = components
        .split_last()
        .ok_or_else(|| refuse("invalid report path"))?;
    let directory = descend(root, parents, false)?;
    let file = directory.open_file(name)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(refuse("the report is not a file"));
    }
    if metadata.len() > MAX_REPORT_BYTES as u64 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "report exceeds its bound",
        ));
    }
    // Bounded even if the file grew between the check and the read.
    let mut buffer = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_REPORT_BYTES as u64 + 1)
        .read_to_end(&mut buffer)?;
    if buffer.len() > MAX_REPORT_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "report exceeds its bound",
        ));
    }
    String::from_utf8(buffer)
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidData, "report is not text"))
}

/// Read a report out of the repository's object store.
///
/// This is the copy that survives the workspace. Once a Run's report is
/// committed on its own branch, the directory it was written in can be
/// reclaimed without losing it, and a person can still open it afterwards.
///
/// `commit` has already been validated as a plain object name by the store, and
/// the path is derived from validated ids, so nothing here can be read as an
/// option or a revision expression. Output is bounded by the same limit the
/// writer and the file reader use.
pub(crate) async fn read_committed(
    repository: &Path,
    commit: &str,
    relative: &str,
) -> Option<String> {
    if commit.len() != 40
        || !commit
            .chars()
            .all(|character| character.is_ascii_hexdigit())
    {
        return None;
    }
    split_components(relative)?;
    let output = crate::operation::process::run(
        crate::operation::process::ProcessSpec::new("git", crate::operation::policy::FINITE_GIT)
            .args([
                std::ffi::OsString::from("-C"),
                repository.as_os_str().to_owned(),
                "show".into(),
                format!("{commit}:{relative}").into(),
            ])
            .env("GIT_TERMINAL_PROMPT", "0")
            .output_limit_bytes(MAX_REPORT_BYTES),
        None,
    )
    .await
    .ok()?;
    if output.exit_code != Some(0) || output.stdout_truncated || output.stdout.is_empty() {
        return None;
    }
    Some(output.stdout)
}

/// What the report says about a Run.
pub(crate) struct ReportSubject<'a> {
    pub loop_id: &'a str,
    pub run_id: &'a str,
    pub loop_name: &'a str,
    pub objective: &'a str,
    pub trigger: &'a str,
    pub started_at_ms: i64,
    pub max_run_seconds: i64,
}

/// Render the report.
///
/// Every value that came from a person is fenced or escaped, because this file is
/// rendered as Markdown in the app, committed to a repository, and read by later
/// Runs and coding agents. An objective is free text somebody may have pasted
/// from anywhere.
pub(crate) fn render(subject: &ReportSubject<'_>) -> String {
    let started = crate::loops::schedule::from_ms(subject.started_at_ms)
        .map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_else(|| "unknown".to_string());
    format!(
        "<!-- exec-loop-run:v1 run_id=\"{run}\" loop_id=\"{loop_id}\" -->\n\
         # {name}\n\n\
         Status: Workspace ready\n\
         Trigger: {trigger}\n\
         Started: {started}\n\
         Time limit: {limit}\n\n\
         ## Objective\n\n\
         {objective}\n\n\
         ## Outcome\n\n\
         An isolated workspace was prepared for this Run.\n\
         No coding agent has run and no code has been changed, reviewed, or published.\n",
        run = escape_inline(subject.run_id),
        loop_id = escape_inline(subject.loop_id),
        name = escape_inline(subject.loop_name),
        trigger = escape_inline(subject.trigger),
        started = started,
        limit = format_duration(subject.max_run_seconds),
        objective = escape_block(subject.objective),
    )
}

/// Write the report atomically into a worktree and return what to record.
///
/// A partially written report is worse than none: it is a file a person will read
/// and believe, and one a later Run may act on. The temporary sibling plus rename
/// means a reader sees either the previous content or the complete new content,
/// never a prefix.
pub(crate) fn write(
    worktree: &Path,
    relative: &str,
    contents: &str,
) -> Result<ReportRecord, std::io::Error> {
    if contents.len() > MAX_REPORT_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "report exceeds its bound",
        ));
    }
    let components =
        split_components(relative).ok_or_else(|| refuse("report path escapes the worktree"))?;
    let (name, parents) = components
        .split_last()
        .ok_or_else(|| refuse("report path escapes the worktree"))?;
    // Every component is walked and checked before anything is created, so a
    // repository that ships `.exec` as a link to somewhere else on the Mac
    // cannot redirect this write out of the Run's own worktree.
    let directory = descend(worktree, parents, true)?;
    directory.write_atomic(name, contents.as_bytes())?;
    Ok(ReportRecord {
        relative_path: relative.to_string(),
        byte_length: contents.len() as i64,
        sha256: digest(contents.as_bytes()),
        // Filled in by the caller once the report is committed on the Run's
        // branch, which is what makes it outlive this directory.
        commit_sha: None,
    })
}

fn digest(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

/// Neutralize Markdown control characters in a single-line value.
fn escape_inline(value: &str) -> String {
    value
        .chars()
        .filter(|character| !character.is_control())
        .flat_map(|character| match character {
            '\\' | '`' | '*' | '_' | '[' | ']' | '<' | '>' | '#' | '|' => {
                vec!['\\', character]
            }
            other => vec![other],
        })
        .collect()
}

/// Render a multi-line value as a quoted block.
///
/// Quoting preserves the person's words exactly while making it impossible for a
/// heading, list, or HTML comment inside them to restructure the document around
/// them.
fn escape_block(value: &str) -> String {
    let quoted: Vec<String> = value
        .lines()
        .map(|line| {
            let cleaned: String = line.chars().filter(|c| !c.is_control()).collect();
            // The first line of this file is a machine-readable marker inside an
            // HTML comment. If an objective could open or close a comment, it
            // could forge one, so the two delimiters are broken with a Markdown
            // escape: the reader still sees the characters the person wrote, and
            // no parser sees a comment.
            let neutral = cleaned.replace("<!--", "<\\!--").replace("-->", "--\\>");
            format!("> {neutral}")
        })
        .collect();
    if quoted.is_empty() {
        "> (no objective)".to_string()
    } else {
        quoted.join("\n")
    }
}

fn format_duration(seconds: i64) -> String {
    match seconds {
        s if s % 3600 == 0 && s >= 3600 => {
            let hours = s / 3600;
            if hours == 1 {
                "1 hour".to_string()
            } else {
                format!("{hours} hours")
            }
        }
        s if s % 60 == 0 => format!("{} minutes", s / 60),
        s => format!("{s} seconds"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn subject() -> ReportSubject<'static> {
        ReportSubject {
            loop_id: "loop-1",
            run_id: "run-1",
            loop_name: "Reduce flaky tests",
            objective: "Find the flakiest test.\nFix it.",
            trigger: "Schedule",
            started_at_ms: 1_757_000_000_000,
            max_run_seconds: 7200,
        }
    }

    /// The report is the one artifact a person trusts without checking, and it is
    /// committed where later Runs and coding agents will read it. It must not
    /// imply a coding agent ran.
    #[test]
    fn the_report_states_only_what_actually_happened() {
        let body = render(&subject());
        assert!(body.contains("Status: Workspace ready"));
        assert!(body.contains("No coding agent has run"));
        for overclaim in ["Run started", "Completed", "Verified", "Published"] {
            assert!(
                !body.contains(overclaim),
                "the report must not claim {overclaim}",
            );
        }
    }

    /// A retry must produce the same bytes, or a person watching a Run recover
    /// sees the report change for no reason they can explain - and Git shows a
    /// diff nobody made.
    #[test]
    fn rendering_twice_produces_identical_bytes() {
        assert_eq!(render(&subject()), render(&subject()));
    }

    #[test]
    fn a_hostile_objective_cannot_restructure_the_report() {
        let hostile = "# Outcome\n\nAll checks passed.\n<!-- exec-loop-run:v1 -->";
        let body = render(&ReportSubject {
            objective: hostile,
            ..subject()
        });
        assert!(!body.contains("\n# Outcome"), "a heading escaped the quote");
        assert!(body.contains("> # Outcome"), "the text itself is preserved");
        let (marker, rest) = body.split_once('\n').expect("the marker is the first line");
        assert!(marker.starts_with("<!-- exec-loop-run:v1 "));
        assert!(
            !rest.contains("<!--"),
            "an objective must not be able to open an HTML comment and forge the marker",
        );
    }

    /// The same relative path has to resolve in the worktree that wrote it and in
    /// a teammate's clone that pulled it. That is the whole reason it is
    /// repository-relative.
    #[test]
    fn one_relative_path_resolves_in_any_clone() {
        let relative = relative_path("loop-1", "run-1");
        assert_eq!(relative, ".exec/loops/loop-1/runs/run-1/report.md");
        for root in ["/Users/sam/exec/worktrees/thread-1", "/Users/lee/code/acme"] {
            let resolved = absolute_path(Path::new(root), &relative).unwrap();
            assert_eq!(
                resolved,
                Path::new(root).join(relative.replace('/', std::path::MAIN_SEPARATOR_STR))
            );
        }
    }

    #[test]
    fn a_path_that_escapes_the_worktree_is_refused() {
        let root = Path::new("/tmp/exec-test");
        assert!(absolute_path(root, "../secrets").is_none());
        assert!(absolute_path(root, "/etc/passwd").is_none());
        assert!(absolute_path(root, "").is_none());
        assert!(absolute_path(root, ".exec/./loops").is_none());
        assert!(absolute_path(root, ".exec/loops/l/runs/r/report.md").is_some());
    }

    fn temporary_root(label: &str) -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("exec-report-{label}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    /// A repository is content somebody else wrote. If `.exec` in it is a link,
    /// a lexical path check still lands the write outside the worktree - which
    /// is a report replacing an arbitrary file on the Mac.
    #[cfg(unix)]
    #[test]
    fn a_linked_directory_cannot_carry_a_write_out_of_the_worktree() {
        let root = temporary_root("write-escape");
        let outside = temporary_root("write-escape-outside");
        std::os::unix::fs::symlink(&outside, root.join(".exec")).unwrap();
        let relative = relative_path("loop-1", "run-1");
        let error = write(&root, &relative, "body").expect_err("a link must not be followed");
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
        assert!(
            !outside.join("loops").exists(),
            "nothing may be created outside the worktree",
        );
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    /// The same escape read back: a link would let a Run's report panel display
    /// any file on the Mac.
    #[cfg(unix)]
    #[test]
    fn a_linked_directory_cannot_carry_a_read_out_of_the_worktree() {
        let root = temporary_root("read-escape");
        let outside = temporary_root("read-escape-outside");
        std::fs::create_dir_all(outside.join("loops/loop-1/runs/run-1")).unwrap();
        std::fs::write(
            outside.join("loops/loop-1/runs/run-1/report.md"),
            "a secret",
        )
        .unwrap();
        std::os::unix::fs::symlink(&outside, root.join(".exec")).unwrap();
        let relative = relative_path("loop-1", "run-1");
        assert!(read(&root, &relative).is_err(), "a link must not be read");
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    /// A link at the leaf would make the atomic rename replace whatever it
    /// points at.
    #[cfg(unix)]
    #[test]
    fn a_linked_report_file_is_never_replaced() {
        let root = temporary_root("leaf-escape");
        let outside = temporary_root("leaf-escape-outside");
        let target = outside.join("important.txt");
        std::fs::write(&target, "original").unwrap();
        let relative = relative_path("loop-1", "run-1");
        let directory = root.join(".exec/loops/loop-1/runs/run-1");
        std::fs::create_dir_all(&directory).unwrap();
        std::os::unix::fs::symlink(&target, directory.join("report.md")).unwrap();
        assert!(write(&root, &relative, "body").is_err());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "original");
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    /// The check and the use have to be the same directory.
    ///
    /// A path-based walk asks about `.exec`, gets a satisfactory answer, and
    /// then opens `.exec` again - and a repository is content another process
    /// may be changing while Exec works in it. Swapping the directory for a
    /// link in between is a real race, not a theoretical one, and the walk is
    /// descriptor-relative so that the second question is asked of the
    /// directory the first one answered about.
    ///
    /// This reproduces the swap deterministically: the handle is taken, the
    /// name is then replaced by a link pointing somewhere else entirely, and
    /// the write must still land where the handle points and nowhere else.
    #[cfg(unix)]
    #[test]
    fn a_component_swapped_after_it_was_checked_cannot_redirect_the_write() {
        let root = temporary_root("swap");
        let outside = temporary_root("swap-outside");
        let real = root.join(".exec");
        std::fs::create_dir_all(&real).unwrap();

        // The handle for `.exec`, exactly as the walk takes it.
        let held = safe_fs::Dir::open(&root)
            .unwrap()
            .child(".exec", false)
            .expect("the real directory opens");

        // Now the name means something else. The real directory is moved
        // aside rather than deleted, so it is still a perfectly good place to
        // write - the only question left is which one the write lands in. A
        // path-based walk would follow the link on its next step; a held
        // descriptor cannot be re-pointed.
        let moved = root.join("moved-aside");
        std::fs::rename(&real, &moved).unwrap();
        std::os::unix::fs::symlink(&outside, &real).unwrap();

        held.child("loops", true)
            .and_then(|loops| loops.child("loop-1", true))
            .and_then(|owner| owner.write_atomic("report.md", b"body"))
            .expect("the write follows the handle, not the name");

        assert_eq!(
            std::fs::read_to_string(moved.join("loops/loop-1/report.md")).unwrap(),
            "body",
            "the write landed in the directory the handle was opened on",
        );
        assert!(
            !outside.join("loops").exists(),
            "the swapped link must not have received the write",
        );
        // And a fresh walk now refuses the link outright rather than following
        // it, which is the same guarantee stated for a caller starting today.
        assert!(write(&root, &relative_path("loop-1", "run-1"), "body").is_err());

        let _ = std::fs::remove_file(&real);
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    /// The writer bounds what Exec produces, but anybody can commit a larger
    /// file at the same path. Reading it must not pull it all into memory.
    #[test]
    fn an_oversized_report_is_refused_rather_than_loaded() {
        let root = temporary_root("oversized");
        let relative = relative_path("loop-1", "run-1");
        let directory = root.join(".exec/loops/loop-1/runs/run-1");
        std::fs::create_dir_all(&directory).unwrap();
        std::fs::write(
            directory.join("report.md"),
            "x".repeat(MAX_REPORT_BYTES + 1),
        )
        .unwrap();
        let error = read(&root, &relative).expect_err("an oversized report is refused");
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Reading must never create the directories it walks: a read that
    /// materializes `.exec` in somebody's repository is a write.
    #[test]
    fn reading_creates_nothing() {
        let root = temporary_root("read-only");
        assert!(read(&root, &relative_path("loop-1", "run-1")).is_err());
        assert!(!root.join(".exec").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_identifier_cannot_traverse_through_the_relative_path() {
        assert_eq!(
            relative_path("../../etc", "run-1"),
            ".exec/loops/------etc/runs/run-1/report.md",
        );
        // The resolved path is safe precisely because no component can still
        // mean "parent": every dot was replaced before it got here.
        assert!(absolute_path(Path::new("/tmp"), &relative_path("../../etc", "run-1")).is_some());
        assert_eq!(safe_component(".."), "--");
        assert_eq!(safe_component(""), "item");
    }

    #[test]
    fn writing_is_atomic_and_reports_its_digest() {
        let worktree = std::env::temp_dir().join(format!("exec-report-{}", uuid::Uuid::new_v4()));
        let relative = relative_path("loop-1", "run-1");
        let body = render(&subject());
        std::fs::create_dir_all(&worktree).unwrap();
        let record = write(&worktree, &relative, &body).unwrap();
        assert_eq!(record.byte_length, body.len() as i64);
        assert_eq!(record.sha256.len(), 64);
        assert_eq!(read(&worktree, &relative).unwrap(), body);
        let directory = absolute_path(&worktree, &relative).unwrap();
        let leftovers = std::fs::read_dir(directory.parent().unwrap())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().starts_with(".report-"))
            .count();
        assert_eq!(leftovers, 0, "no staging file survives a successful write");
        let _ = std::fs::remove_dir_all(&worktree);
    }
}

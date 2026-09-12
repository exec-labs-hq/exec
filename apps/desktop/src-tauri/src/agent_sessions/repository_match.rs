//! Canonical repository identity, resolved from the filesystem.
//!
//! ## Why this does not run `git`
//!
//! The obvious implementation is `git rev-parse --git-common-dir` per recorded
//! working directory. It is also the wrong one here. A refresh can face a few
//! hundred distinct working directories, a process spawn plus Git start-up is
//! several milliseconds each, and the whole refresh has a two-second budget per
//! provider. That arithmetic does not close, and it would spend it again on
//! every refresh.
//!
//! What Git itself does is cheap and stable: walk up until something named
//! `.git` appears; a directory is the git dir, a file contains `gitdir: <path>`
//! pointing at a per-worktree directory, and a `commondir` file beside that
//! points back at the shared one. Reading those files answers the question with
//! two `stat`s and at most two small reads, no subprocess, and no PATH
//! assumptions.
//!
//! ## Why identity is device and inode
//!
//! Comparing canonical path strings is wrong on the platform this ships on
//! first. APFS is case-insensitive by default, so `/Users/x/vox/.git` and
//! `/Users/x/Vox/.git` are one directory with two spellings, and canonicalizing
//! preserves whichever spelling was asked for. macOS also stores both NFC and
//! NFD forms of the same name. `(device, inode)` has neither problem: it is the
//! kernel's own answer to "is this the same directory".

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use super::types::{FileFingerprint, RepositoryIdentity, MAX_IDENTITY_ENTRIES};

/// Directory levels walked upwards looking for `.git`.
const MAX_UPWARD_LEVELS: usize = 40;

/// Bytes read from a `.git` file or a `commondir` file. Both hold one path.
const MAX_POINTER_BYTES: usize = 4 * 1024;

/// Identity of one directory, plus everything the answer depended on.
///
/// Validating only the working directory was not enough. `git worktree move`,
/// re-running `git init`, or repointing a `.git` file changes which repository a
/// directory belongs to while the directory itself keeps its inode, so a cache
/// that checked one inode would keep serving the old repository forever. Both
/// halves of the derivation are therefore recorded and both are revalidated.
#[derive(Debug, Clone, Copy)]
struct CachedIdentity {
    /// Identity of the working directory itself.
    directory: FileFingerprint,
    /// Identity and modification time of the `.git` entry the walk stopped at.
    git_entry: FileFingerprint,
    repository: Option<RepositoryIdentity>,
}

/// Resolve `(device, inode)` for a path without following it any further than
/// the platform already has.
pub fn fingerprint(path: &Path) -> Option<FileFingerprint> {
    fingerprint_of(&std::fs::metadata(path).ok()?)
}

/// Same, for metadata already obtained - notably from an open file descriptor,
/// where re-resolving the path would reintroduce the race being closed.
pub fn fingerprint_of(metadata: &std::fs::Metadata) -> Option<FileFingerprint> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(FileFingerprint {
            device: metadata.dev(),
            inode: metadata.ino(),
            size: metadata.len(),
            modified_ms: modified_ms(metadata),
        })
    }
    #[cfg(not(unix))]
    {
        // Windows is not a supported platform for this feature. Size and
        // modification time still distinguish a changed file; identity falls
        // back to zero, which only ever makes the comparison stricter.
        Some(FileFingerprint {
            device: 0,
            inode: 0,
            size: metadata.len(),
            modified_ms: modified_ms(metadata),
        })
    }
}

fn modified_ms(metadata: &std::fs::Metadata) -> i64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}

/// Resolve the identity of the repository family owning `working_directory`.
///
/// Returns `None` when the directory does not exist, is not inside a Git
/// repository, or the repository's pointers cannot be read. `None` means
/// "unknown", and an unknown session is omitted rather than guessed at.
pub fn resolve_identity(working_directory: &Path) -> Option<RepositoryIdentity> {
    resolve_identity_detail(working_directory).map(|(identity, _, _)| identity)
}

/// The same resolution, plus the fingerprint of the `.git` entry it depended on
/// and whether that entry is safe to memoize.
///
/// The second value is what makes the memo safe to reuse.
fn resolve_identity_detail(
    working_directory: &Path,
) -> Option<(RepositoryIdentity, FileFingerprint, bool)> {
    let mut current = working_directory.to_path_buf();
    for _ in 0..MAX_UPWARD_LEVELS {
        let dot_git = current.join(".git");
        let Ok(metadata) = std::fs::metadata(&dot_git) else {
            if !current.pop() {
                break;
            }
            continue;
        };
        let entry_fingerprint = fingerprint_of(&metadata)?;
        if metadata.is_dir() {
            return identity_of(&common_dir_of(&dot_git)).map(|id| (id, entry_fingerprint, true));
        }
        if metadata.is_file() {
            let git_dir = read_gitdir_pointer(&dot_git, &current)?;
            // A linked worktree's `.git` file points at a git directory whose
            // `commondir` file may change without changing this outer file.
            // Do not memoize that derived identity unless every dependency is
            // fingerprinted. Re-resolving two tiny pointer files is cheap and
            // avoids assigning a session to a repository it no longer belongs
            // to.
            return identity_of(&common_dir_of(&git_dir)).map(|id| (id, entry_fingerprint, false));
        }
        if !current.pop() {
            break;
        }
    }
    None
}

/// Fingerprint of the `.git` entry above a directory, without resolving further.
///
/// Used to check a memo entry: if the `.git` a previous resolution stopped at
/// is not the same object with the same modification time, the answer it
/// produced cannot be trusted.
fn git_entry_fingerprint(working_directory: &Path) -> Option<FileFingerprint> {
    let mut current = working_directory.to_path_buf();
    for _ in 0..MAX_UPWARD_LEVELS {
        if let Ok(metadata) = std::fs::metadata(current.join(".git")) {
            return fingerprint_of(&metadata);
        }
        if !current.pop() {
            break;
        }
    }
    None
}

/// A linked worktree's git dir contains `commondir`, whose contents point at
/// the shared directory. Its absence means this *is* the shared directory.
pub(crate) fn common_dir_of(git_dir: &Path) -> PathBuf {
    let pointer = git_dir.join("commondir");
    let Some(target) = read_pointer_file(&pointer, None) else {
        return git_dir.to_path_buf();
    };
    if target.is_absolute() {
        target
    } else {
        git_dir.join(target)
    }
}

/// Read `gitdir: <path>` out of a `.git` file, resolved against its directory.
fn read_gitdir_pointer(dot_git_file: &Path, base: &Path) -> Option<PathBuf> {
    let target = read_pointer_file(dot_git_file, Some("gitdir:"))?;
    Some(if target.is_absolute() {
        target
    } else {
        base.join(target)
    })
}

/// Read one bounded single-path pointer file.
///
/// The size check happens before the read, so a file that is not what it claims
/// to be cannot pull an arbitrary amount of memory into this process.
fn read_pointer_file(path: &Path, prefix: Option<&str>) -> Option<PathBuf> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_POINTER_BYTES as u64 {
        return None;
    }
    let contents = std::fs::read_to_string(path).ok()?;
    let line = contents.lines().next()?.trim();
    let value = match prefix {
        Some(prefix) => line.strip_prefix(prefix)?.trim(),
        None => line,
    };
    (!value.is_empty()).then(|| PathBuf::from(value))
}

fn identity_of(git_common_dir: &Path) -> Option<RepositoryIdentity> {
    let fingerprint = fingerprint(git_common_dir)?;
    Some(RepositoryIdentity {
        device: fingerprint.device,
        inode: fingerprint.inode,
    })
}

/// A long-lived memo from working directory to repository identity.
///
/// A directory's repository does not change while that directory exists, so
/// this survives refreshes rather than being rebuilt by each one. It is
/// validated rather than trusted: an entry is reused only while the path still
/// names the same directory, which is what makes a deleted-and-recreated
/// worktree resolve again instead of inheriting a stale answer.
pub struct IdentityCache {
    entries: Mutex<HashMap<PathBuf, CachedIdentity>>,
}

impl IdentityCache {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
        }
    }

    /// Identity for one working directory, resolving and memoizing on a miss.
    ///
    /// **Blocking.** Callers are already on a worker.
    pub fn identity(&self, working_directory: &Path) -> Option<RepositoryIdentity> {
        if let Some(current) = fingerprint(working_directory) {
            let cached = self
                .entries
                .lock()
                .ok()
                .and_then(|entries| entries.get(working_directory).copied());
            if let Some(entry) = cached {
                let same_directory = entry.directory.device == current.device
                    && entry.directory.inode == current.inode;
                // The `.git` entry is revalidated too, so moving a worktree,
                // repointing its `gitdir:`, or re-initialising a repository
                // invalidates the answer instead of being inherited by it.
                if same_directory
                    && git_entry_fingerprint(working_directory) == Some(entry.git_entry)
                {
                    return entry.repository;
                }
            }
            let detail = resolve_identity_detail(working_directory);
            let resolved = detail.map(|(identity, _, _)| identity);
            let git_entry = detail.map(|(_, fingerprint, _)| fingerprint);
            let cacheable = detail.is_some_and(|(_, _, cacheable)| cacheable);
            if let Ok(mut entries) = self.entries.lock() {
                // A plain cap with a clear-on-overflow policy. The alternative - a
                // real LRU - would need per-hit bookkeeping to protect a cache
                // whose entire cost of being wrong is one extra pair of stats.
                if entries.len() >= MAX_IDENTITY_ENTRIES {
                    entries.clear();
                }
                // A directory with no repository above it has nothing stable to
                // key a memo on, so it is simply re-resolved. That costs a handful
                // of stats and cannot go stale.
                if cacheable {
                    if let Some(git_entry) = git_entry {
                        entries.insert(
                            working_directory.to_path_buf(),
                            CachedIdentity {
                                directory: current,
                                git_entry,
                                repository: resolved,
                            },
                        );
                    }
                }
            }
            if resolved.is_some() {
                return resolved;
            }
        }

        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_dir(name: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!(
            "exec-agent-sessions-{}-{}",
            name,
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&base).expect("temp dir");
        base
    }

    #[test]
    fn ordinary_repository_resolves_to_its_git_directory() {
        let root = temp_dir("plain");
        fs::create_dir_all(root.join(".git")).expect("git dir");
        fs::create_dir_all(root.join("src/nested")).expect("nested");

        let from_root = resolve_identity(&root).expect("identity at root");
        let from_nested = resolve_identity(&root.join("src/nested")).expect("identity nested");
        assert_eq!(from_root, from_nested);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn linked_worktree_shares_identity_with_its_main_checkout() {
        let main = temp_dir("main");
        let git_dir = main.join(".git");
        fs::create_dir_all(git_dir.join("worktrees/feature")).expect("worktree metadata");

        let linked = temp_dir("linked");
        fs::write(
            linked.join(".git"),
            format!("gitdir: {}\n", git_dir.join("worktrees/feature").display()),
        )
        .expect("gitdir file");
        fs::write(git_dir.join("worktrees/feature/commondir"), "../..\n").expect("commondir");

        let main_identity = resolve_identity(&main).expect("main identity");
        let linked_identity = resolve_identity(&linked).expect("linked identity");
        assert_eq!(main_identity, linked_identity);

        let _ = fs::remove_dir_all(&main);
        let _ = fs::remove_dir_all(&linked);
    }

    #[test]
    fn cache_reresolves_a_linked_worktree_when_its_common_dir_changes() {
        let first_main = temp_dir("first-main");
        let linked_git_dir = first_main.join(".git/worktrees/feature");
        fs::create_dir_all(&linked_git_dir).expect("first worktree metadata");

        let second_main = temp_dir("second-main");
        fs::create_dir_all(second_main.join(".git")).expect("second git dir");

        let linked = temp_dir("linked-repointed");
        fs::write(
            linked.join(".git"),
            format!("gitdir: {}\n", linked_git_dir.display()),
        )
        .expect("gitdir file");
        fs::write(linked_git_dir.join("commondir"), "../..\n").expect("first commondir");

        let cache = IdentityCache::new();
        let before = cache.identity(&linked).expect("first linked identity");
        assert_eq!(
            before,
            resolve_identity(&first_main).expect("first main identity")
        );

        // `linked/.git` remains untouched. Only the nested dependency changes,
        // which is why linked worktrees must be re-resolved instead of cached
        // from the outer pointer's fingerprint.
        fs::write(
            linked_git_dir.join("commondir"),
            format!("{}\n", second_main.join(".git").display()),
        )
        .expect("second commondir");

        let after = cache.identity(&linked).expect("second linked identity");
        assert_eq!(
            after,
            resolve_identity(&second_main).expect("second main identity")
        );
        assert_ne!(before, after);

        let _ = fs::remove_dir_all(&first_main);
        let _ = fs::remove_dir_all(&second_main);
        let _ = fs::remove_dir_all(&linked);
    }

    #[test]
    fn unrelated_repositories_with_the_same_name_stay_distinct() {
        let first = temp_dir("same-name");
        let second = temp_dir("same-name");
        fs::create_dir_all(first.join("vox/.git")).expect("first git");
        fs::create_dir_all(second.join("vox/.git")).expect("second git");

        let left = resolve_identity(&first.join("vox")).expect("left");
        let right = resolve_identity(&second.join("vox")).expect("right");
        assert_ne!(left, right);

        let _ = fs::remove_dir_all(&first);
        let _ = fs::remove_dir_all(&second);
    }

    #[test]
    fn a_directory_outside_any_repository_has_no_identity() {
        let root = temp_dir("bare");
        assert!(resolve_identity(&root).is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cache_reresolves_after_the_directory_is_replaced() {
        let root = temp_dir("recreated");
        let work = root.join("work");
        fs::create_dir_all(work.join(".git")).expect("git dir");
        let cache = IdentityCache::new();
        let first = cache.identity(&work).expect("first identity");

        fs::remove_dir_all(&work).expect("remove");
        fs::create_dir_all(work.join(".git")).expect("recreate");
        let second = cache.identity(&work).expect("second identity");

        // The path is the same and the memo has an entry for it, so a cache
        // that trusted the path alone would have returned the old inode here.
        assert_ne!(first, second);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn pointer_files_larger_than_the_bound_are_refused() {
        let root = temp_dir("huge-pointer");
        let work = root.join("work");
        fs::create_dir_all(&work).expect("work");
        fs::write(work.join(".git"), "x".repeat(MAX_POINTER_BYTES + 1)).expect("pointer");
        assert!(resolve_identity(&work).is_none());
        let _ = fs::remove_dir_all(&root);
    }
}

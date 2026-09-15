use super::*;

/// Arrange children for a last-in-first-out directory stack.
///
/// Directories are pushed in ascending order so the newest lexical directory
/// is popped first. Files are handled immediately, so their order is directly
/// descending. Date-shaped provider trees such as Codex's `YYYY/MM/DD` layout
/// and timestamped rollout names therefore reach current work first.
pub(in crate::agent_sessions::index) fn order_children(
    directories: &mut [PathBuf],
    files: &mut [PathBuf],
) {
    directories.sort();
    files.sort_by(|left, right| right.cmp(left));
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::agent_sessions::index) enum WalkStop {
    Complete,
    Limit,
    Deadline,
}

/// What one root's walk did, and whether it saw everything.
#[derive(Debug, Clone, Copy)]
pub(in crate::agent_sessions::index) struct WalkResult {
    pub(in crate::agent_sessions::index) stop: WalkStop,
    pub(in crate::agent_sessions::index) saw_unreadable_directory: bool,
}

impl WalkResult {
    pub(in crate::agent_sessions::index) fn stopped(
        stop: WalkStop,
        saw_unreadable_directory: bool,
    ) -> Self {
        Self {
            stop,
            saw_unreadable_directory,
        }
    }
}

/// Refuse a root that would turn a scan into a filesystem crawl.
///
/// The roots are compiled in, so this is a guard against a future descriptor
/// rather than against a caller. It costs nothing and it is the difference
/// between a bug and an incident.
pub(in crate::agent_sessions::index) fn is_admissible_root(root: &Path) -> bool {
    if !root.is_absolute() {
        return false;
    }
    // A session root is always several levels below the home directory. `/`,
    // `/Users`, and `~` itself are never one.
    root.components().count() >= 4
}

impl SessionIndex {
    pub(in crate::agent_sessions::index) fn walk(
        &self,
        adapter: &'static dyn SessionSourceAdapter,
        root: &Path,
        deadline: Instant,
        report: &mut ProviderReport,
        seen: &mut Vec<PathBuf>,
    ) -> WalkResult {
        // An explicit stack rather than recursion: the depth bound is then a
        // property of the data structure instead of a property of the call
        // stack, and a symlink loop cannot turn into a stack overflow.
        let mut stack: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
        let mut saw_unreadable_directory = false;

        while let Some((directory, depth)) = stack.pop() {
            if Instant::now() >= deadline {
                return WalkResult::stopped(WalkStop::Deadline, saw_unreadable_directory);
            }
            let Ok(entries) = std::fs::read_dir(&directory) else {
                // One unreadable subdirectory is not a provider failure: the
                // rest of the provider's history is still worth showing. It
                // does mean this enumeration cannot be used as evidence that
                // anything was deleted.
                saw_unreadable_directory = true;
                continue;
            };
            // `read_dir` order is unspecified. Walking it as supplied made a
            // short, bounded scan spend its time on arbitrary old Codex
            // rollouts while newer, date-named directories waited behind
            // them. Keep the collection bounded, then visit lexically newer
            // files and directories first. Provider files whose names are not
            // chronological still receive a stable, fair order.
            let mut directories = Vec::new();
            let mut files = Vec::new();
            for entry in entries.flatten() {
                if Instant::now() >= deadline {
                    return WalkResult::stopped(WalkStop::Deadline, saw_unreadable_directory);
                }
                if directories.len() + files.len() >= MAX_DIRECTORY_ENTRIES {
                    return WalkResult::stopped(WalkStop::Limit, saw_unreadable_directory);
                }
                // `file_type` on the entry does not follow symlinks, so a link
                // pointing outside the root is skipped rather than walked into.
                let Ok(file_type) = entry.file_type() else {
                    continue;
                };
                let path = entry.path();
                if file_type.is_dir() {
                    directories.push(path);
                    continue;
                }
                if file_type.is_file() {
                    files.push(path);
                }
            }

            // The stack is last-in-first-out, so ascending insertion visits
            // the lexically newest child directory next. Files are processed
            // directly and therefore sort in the opposite direction.
            order_children(&mut directories, &mut files);
            if depth < MAX_SCAN_DEPTH {
                for directory in directories {
                    stack.push((directory, depth + 1));
                }
            }
            for path in files {
                if report.examined >= MAX_CANDIDATES_PER_PROVIDER {
                    return WalkResult::stopped(WalkStop::Limit, saw_unreadable_directory);
                }
                if Instant::now() >= deadline {
                    return WalkResult::stopped(WalkStop::Deadline, saw_unreadable_directory);
                }
                let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
                    continue;
                };
                if !adapter.is_candidate(name) {
                    continue;
                }
                report.examined += 1;
                match self.absorb_candidate(adapter, &path, report) {
                    CandidateAdmission::Admitted => {
                        report.admitted += 1;
                        seen.push(path);
                    }
                    CandidateAdmission::Omitted => {
                        report.omitted += 1;
                        seen.push(path);
                    }
                    CandidateAdmission::Unaccounted => {}
                }
            }
        }
        WalkResult::stopped(WalkStop::Complete, saw_unreadable_directory)
    }
}

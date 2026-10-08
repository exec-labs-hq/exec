//! Internal component of the usage projection.

use super::*;

/// What one root directory looked like before it was walked.
enum RootState {
    Readable,
    Absent,
    NotDirectory,
    Unreadable,
}

fn root_state(root: &Path) -> RootState {
    match fs::metadata(root) {
        Ok(metadata) if metadata.is_dir() => RootState::Readable,
        Ok(_) => RootState::NotDirectory,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => RootState::Absent,
        Err(_) => RootState::Unreadable,
    }
}

/// Transcript files that may hold in-window usage, newest first.
struct Candidates {
    /// `(modified time in unix seconds, path)`.
    files: Vec<(i64, PathBuf)>,
    incomplete: bool,
    limited: bool,
}

/// Walks one root without following symlinks. A file last modified before the
/// window opened cannot contain in-window usage, because these logs are
/// append-only, so it is skipped without being read.
fn collect_candidates(
    root: &Path,
    provider: JsonlProvider,
    cutoff_timestamp: i64,
    deadline: Instant,
    candidates: &mut Candidates,
) {
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((directory, depth)) = stack.pop() {
        if Instant::now() >= deadline {
            candidates.limited = true;
            return;
        }
        let Ok(entries) = fs::read_dir(&directory) else {
            candidates.incomplete = true;
            continue;
        };
        for (index, entry) in entries.flatten().enumerate() {
            if index >= MAX_DIRECTORY_ENTRIES {
                candidates.limited = true;
                break;
            }
            // FileType is deliberately used instead of metadata so symlinks
            // cannot lead this fixed-root reader outside the provider root.
            let Ok(kind) = entry.file_type() else {
                candidates.incomplete = true;
                continue;
            };
            if kind.is_dir() {
                if depth < MAX_SCAN_DEPTH {
                    stack.push((entry.path(), depth + 1));
                }
                continue;
            }
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                candidates.incomplete = true;
                continue;
            };
            if !kind.is_file() || !is_candidate(provider, name) {
                continue;
            }
            // An unreadable modified time cannot prove the file old, so it is kept.
            let modified = entry
                .metadata()
                .and_then(|metadata| metadata.modified())
                .ok()
                .map(|modified| DateTime::<Utc>::from(modified).timestamp());
            if modified.is_some_and(|modified| modified < cutoff_timestamp) {
                continue;
            }
            candidates
                .files
                .push((modified.unwrap_or(i64::MAX), entry.path()));
        }
    }
}

pub fn scan_jsonl_provider(
    roots: &[PathBuf],
    provider: JsonlProvider,
    cutoff_timestamp: i64,
) -> ProviderScan {
    let states = roots
        .iter()
        .map(|root| root_state(root))
        .collect::<Vec<_>>();
    let readable = roots
        .iter()
        .zip(&states)
        .filter(|(_, state)| matches!(state, RootState::Readable))
        .map(|(root, _)| root)
        .collect::<Vec<_>>();
    if readable.is_empty() {
        let status = if states
            .iter()
            .any(|state| matches!(state, RootState::Unreadable))
        {
            UsageSourceStatus::Unavailable
        } else if states
            .iter()
            .any(|state| matches!(state, RootState::NotDirectory))
        {
            UsageSourceStatus::Partial
        } else {
            UsageSourceStatus::Absent
        };
        return ProviderScan {
            status,
            files: Vec::new(),
        };
    }

    let deadline = Instant::now() + PROVIDER_DEADLINE;
    let mut candidates = Candidates {
        files: Vec::new(),
        incomplete: false,
        limited: false,
    };
    for root in readable {
        collect_candidates(root, provider, cutoff_timestamp, deadline, &mut candidates);
    }
    // Newest first, so a scan that has to stop early loses the oldest history.
    candidates.files.sort_by(|left, right| right.cmp(left));
    if candidates.files.len() > MAX_FILES_PER_PROVIDER {
        candidates.files.truncate(MAX_FILES_PER_PROVIDER);
        candidates.limited = true;
    }

    let mut scan = ProviderScan::default();
    let mut seen = HashSet::new();
    for (_, path) in &candidates.files {
        if Instant::now() >= deadline {
            candidates.limited = true;
            break;
        }
        match parse_jsonl_usage(path, provider, cutoff_timestamp, deadline, &mut seen) {
            Some(parsed) => {
                scan.files.push(parsed.usage);
                match parsed.status {
                    JsonlFileStatus::Complete => {}
                    JsonlFileStatus::Partial => candidates.incomplete = true,
                    JsonlFileStatus::Limited => candidates.limited = true,
                }
            }
            None => candidates.incomplete = true,
        }
    }
    scan.status = if candidates.limited {
        UsageSourceStatus::Limited
    } else if candidates.incomplete {
        UsageSourceStatus::Partial
    } else {
        UsageSourceStatus::Available
    };
    scan
}

pub fn is_candidate(provider: JsonlProvider, file_name: &str) -> bool {
    match provider {
        JsonlProvider::Codex | JsonlProvider::ClaudeCode => {
            file_name.ends_with(".jsonl") && !file_name.contains(".settings.")
        }
        JsonlProvider::Pi => {
            !file_name.starts_with('.')
                && !file_name.ends_with(".tmp")
                && !file_name.ends_with(".bak")
        }
        JsonlProvider::CommandCode => {
            file_name.ends_with(".jsonl")
                && !file_name.contains(".checkpoints.")
                && !file_name.contains(".meta.")
        }
    }
}

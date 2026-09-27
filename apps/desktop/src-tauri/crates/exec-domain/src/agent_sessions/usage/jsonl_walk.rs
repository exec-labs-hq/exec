//! Internal component of the usage projection.

use super::*;

pub fn scan_jsonl_provider(
    root: PathBuf,
    provider: JsonlProvider,
    cutoff_timestamp: i64,
) -> ProviderScan {
    let mut scan = ProviderScan::default();
    let root_metadata = match fs::metadata(&root) {
        Ok(metadata) if metadata.is_dir() => metadata,
        Ok(_) => {
            scan.status = UsageSourceStatus::Partial;
            return scan;
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            scan.status = UsageSourceStatus::Absent;
            return scan;
        }
        Err(_) => {
            scan.status = UsageSourceStatus::Unavailable;
            return scan;
        }
    };
    let _ = root_metadata;
    scan.status = UsageSourceStatus::Available;
    let deadline = Instant::now() + PROVIDER_DEADLINE;
    let mut stack = vec![(root, 0usize)];
    let mut candidates = 0usize;
    let mut incomplete = false;
    let mut limited = false;

    while let Some((directory, depth)) = stack.pop() {
        if Instant::now() >= deadline {
            scan.status = UsageSourceStatus::Limited;
            break;
        }
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(_) => {
                incomplete = true;
                continue;
            }
        };
        let mut directories = Vec::new();
        let mut files = Vec::new();
        for entry in entries.flatten() {
            if directories.len() + files.len() >= MAX_DIRECTORY_ENTRIES {
                scan.status = UsageSourceStatus::Limited;
                break;
            }
            let Ok(kind) = entry.file_type() else {
                incomplete = true;
                continue;
            };
            // FileType is deliberately used instead of metadata so symlinks
            // cannot lead this fixed-root reader outside the provider root.
            if kind.is_dir() {
                directories.push(entry.path());
            } else if kind.is_file() {
                files.push(entry.path());
            }
        }
        if scan.status == UsageSourceStatus::Limited {
            break;
        }
        directories.sort();
        files.sort_by(|left, right| right.cmp(left));
        if depth < MAX_SCAN_DEPTH {
            for directory in directories {
                stack.push((directory, depth + 1));
            }
        }
        for file in files {
            if candidates >= MAX_FILES_PER_PROVIDER || Instant::now() >= deadline {
                scan.status = UsageSourceStatus::Limited;
                break;
            }
            let Some(name) = file.file_name().and_then(|name| name.to_str()) else {
                incomplete = true;
                continue;
            };
            if !is_candidate(provider, name) {
                continue;
            }
            candidates += 1;
            match parse_jsonl_usage(
                &file,
                candidates as u64,
                provider,
                cutoff_timestamp,
                deadline,
            ) {
                Some(parsed) => {
                    let file_usage = parsed.usage;
                    scan.records_read = scan
                        .records_read
                        .saturating_add(file_usage.observed_events());
                    scan.files.push(file_usage);
                    match parsed.status {
                        JsonlFileStatus::Complete => {}
                        JsonlFileStatus::Partial => incomplete = true,
                        JsonlFileStatus::Limited => limited = true,
                    }
                }
                None => incomplete = true,
            }
            if Instant::now() >= deadline || candidates >= MAX_FILES_PER_PROVIDER {
                scan.status = UsageSourceStatus::Limited;
                break;
            }
        }
        if scan.status == UsageSourceStatus::Limited {
            break;
        }
    }
    if scan.status == UsageSourceStatus::Available {
        scan.status = if limited {
            UsageSourceStatus::Limited
        } else if incomplete {
            UsageSourceStatus::Partial
        } else {
            UsageSourceStatus::Available
        };
    }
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

use super::*;

/// Result of accounting for a source candidate during an indexed refresh.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::agent_sessions::index) enum CandidateAdmission {
    Admitted,
    Omitted,
    Unaccounted,
}

/// Reject timestamp sentinels and implausible future values before they can
/// affect ordering or a renderer date group.
pub(in crate::agent_sessions::index) fn has_usable_timestamp(timestamp: i64) -> bool {
    // These are historical activity records, not scheduled work. A timestamp
    // in the future has no defensible date group and must never be allowed to
    // make a provider look active today.
    let latest = chrono::Utc::now().timestamp();
    (946_684_800..=latest).contains(&timestamp)
}

/// Drop roughly the oldest tenth of the index when it is full.
///
/// Batched on purpose: evicting one entry per insert would rescan-and-evict in
/// a loop once the cap is reached, which is the worst possible steady state.
fn evict_oldest(entries: &mut HashMap<PathBuf, IndexEntry>) {
    let mut ages: Vec<(PathBuf, i64)> = entries
        .iter()
        .map(|(path, entry)| (path.clone(), entry.updated_at))
        .collect();
    ages.sort_by_key(|(_, updated_at)| *updated_at);
    for (path, _) in ages.into_iter().take(entries.len() / 10 + 1) {
        entries.remove(&path);
    }
}

/// Read one file's header within the byte and record budgets.
///
/// The file is opened read-only, its size is not trusted, and the reader is
/// hard-capped by `take`, so a single enormous line cannot pull the file into
/// memory. Parse failures are silent by design: the file's contents must never
/// reach a log, and the caller only needs to know that no header was produced.
fn read_header(
    adapter: &'static dyn SessionSourceAdapter,
    path: &Path,
) -> (Option<SessionHeader>, bool) {
    let Ok(file) = File::open(path) else {
        return (None, false);
    };
    let mut reader = BufReader::new(file.take(MAX_HEADER_BYTES));
    let mut header = SessionHeader::default();
    adapter.absorb_companion(path, &mut header);
    if header.missing_companion {
        return (None, true);
    }
    let mut line = String::new();

    for _ in 0..MAX_HEADER_RECORDS {
        line.clear();
        // A file containing invalid UTF-8 - a binary file that happens to carry
        // a session-shaped name - stops here rather than being scanned byte by
        // byte for something that looks like JSON.
        let Ok(read) = reader.read_line(&mut line) else {
            return (None, false);
        };
        if read == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(record) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            continue;
        };
        adapter.absorb(&record, &mut header);
        if header.first_prompt.is_none() {
            header.first_prompt = adapter.first_prompt(&record);
        }
        // Not `is_complete`. Identity usually arrives in the first record and
        // the name never does, so stopping at identity is what produced a list
        // of rows all called "Codex session".
        if header.is_settled() {
            return (Some(header), false);
        }
    }
    // Identity is the provider's definition of a session. A title is optional
    // presentation metadata: Codex can replay enough machine context before
    // the first authored turn to exhaust this bounded reader. Refusing such a
    // file loses a real session merely because its preferred title is outside
    // the title window. The catalog uses the provider's short native id when
    // `best_title` is absent, so the row is still distinct and tellable.
    (header.is_complete().then_some(header), false)
}

impl SessionIndex {
    /// Index one candidate, reading it only when its fingerprint changed.
    ///
    /// Returns the source admission result so coverage can distinguish a valid
    /// session from a file that was intentionally omitted.
    pub(in crate::agent_sessions::index) fn absorb_candidate(
        &self,
        adapter: &'static dyn SessionSourceAdapter,
        path: &Path,
        report: &mut ProviderReport,
    ) -> CandidateAdmission {
        let Ok(metadata) = std::fs::metadata(path) else {
            return CandidateAdmission::Unaccounted;
        };
        let Some(fingerprint) = fingerprint_of(&metadata) else {
            return CandidateAdmission::Unaccounted;
        };

        if let Ok(state) = self.state.lock() {
            if let Some(existing) = state.usable.get(path) {
                if existing.fingerprint == fingerprint {
                    return CandidateAdmission::Admitted;
                }
            }
            if let Some(rejected) = state.rejected.get(path) {
                if rejected.fingerprint == fingerprint {
                    return CandidateAdmission::Omitted;
                }
            }
        }

        report.parsed += 1;
        let (header, missing_companion) = read_header(adapter, path);
        let entry = header.and_then(|header| {
            // Resolved before the header is taken apart, since it reads two of
            // the fields that are about to move out.
            let title = header.best_title().map(str::to_string);
            // A file with no title and no first prompt, whose whole content fit
            // inside the header read window, has no conversation in it - typically
            // a session created but never sent to, which the vendor leaves as a
            // single session_meta record (18 KB once base instructions are
            // embedded). Listing those fills the rail with empty rows titled by
            // colliding short ids that open to an empty pane. A file larger than
            // the window may still have its first prompt beyond it (Codex replays
            // AGENTS.md ahead of the person), so those stay admitted with a
            // fallback title.
            if title.is_none() && fingerprint.size <= MAX_HEADER_BYTES {
                return None;
            }
            let provider_session_id = header.provider_session_id?;
            let resume_locator = adapter.resume_locator(path, &provider_session_id)?;
            let recorded_cwd = header.recorded_cwd?;
            let updated_at = fingerprint.modified_ms.div_euclid(1_000);
            if !has_usable_timestamp(updated_at) {
                return None;
            }
            // Identity is resolved here, once per unique working directory
            // across the whole process, rather than once per session.
            let repository = self.identities.identity(&recorded_cwd);
            Some(IndexEntry {
                provider_id: adapter.provider_id(),
                path: path.to_path_buf(),
                fingerprint,
                provider_session_id,
                resume_locator,
                recorded_cwd,
                repository,
                title,
                updated_at,
            })
        });

        let Ok(mut state) = self.state.lock() else {
            return CandidateAdmission::Unaccounted;
        };
        match entry {
            Some(entry) => {
                state.rejected.remove(path);
                if state.usable.len() >= MAX_INDEX_ENTRIES {
                    evict_oldest(&mut state.usable);
                }
                state.usable.insert(path.to_path_buf(), entry);
                CandidateAdmission::Admitted
            }
            None => {
                state.usable.remove(path);
                if !missing_companion {
                    if state.rejected.len() >= MAX_INDEX_ENTRIES {
                        state.rejected.clear();
                    }
                    state.rejected.insert(
                        path.to_path_buf(),
                        RejectedEntry {
                            provider_id: adapter.provider_id(),
                            fingerprint,
                        },
                    );
                }
                CandidateAdmission::Omitted
            }
        }
    }

    pub(in crate::agent_sessions::index) fn prune(
        &self,
        provider_id: &'static str,
        seen: &[PathBuf],
    ) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let seen: std::collections::HashSet<&PathBuf> = seen.iter().collect();
        state
            .usable
            .retain(|path, entry| entry.provider_id != provider_id || seen.contains(path));
        state
            .rejected
            .retain(|path, entry| entry.provider_id != provider_id || seen.contains(path));
    }
}

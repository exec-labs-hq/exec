//! Find the on-disk session file for a provider session id.
//!
//! Exec sometimes knows a session only by the id its agent assigned. Every
//! file-backed agent names or places its transcript by that id, so the file can
//! be rebuilt from the id without trusting any catalog state.

use std::fs;
use std::path::{Path, PathBuf};

use super::{antigravity, SessionSourceAdapter};

const MAX_DEPTH: usize = 4;
const MAX_ENTRIES: usize = 50_000;

fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn search(
    dir: &Path,
    id: &str,
    adapter: &dyn SessionSourceAdapter,
    depth: usize,
    seen: &mut usize,
) -> Option<PathBuf> {
    for entry in fs::read_dir(dir).ok()?.flatten() {
        *seen += 1;
        if *seen > MAX_ENTRIES {
            return None;
        }
        let kind = entry.file_type().ok()?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if kind.is_dir() && depth < MAX_DEPTH {
            if let Some(found) = search(&entry.path(), id, adapter, depth + 1, seen) {
                return Some(found);
            }
        } else if kind.is_file()
            && name.contains(id)
            && name.ends_with(".jsonl")
            && adapter.is_candidate(&name)
        {
            return Some(entry.path());
        }
    }
    None
}

/// The readable JSON or JSONL transcript for one session, when one exists.
///
/// OpenCode keeps sessions in one database, so it has no file and returns `None`.
/// Symlinks are never followed, and the walk is bounded in depth and entries.
pub fn session_file(
    adapter: &dyn SessionSourceAdapter,
    home: &Path,
    session_id: &str,
) -> Option<PathBuf> {
    if !safe_id(session_id) {
        return None;
    }
    if adapter.provider_id() == antigravity::ANTIGRAVITY_PROVIDER_ID {
        return antigravity::transcript_path(home, session_id);
    }
    let mut seen = 0;
    adapter
        .roots(home)
        .iter()
        .find_map(|root| search(root, session_id, adapter, 0, &mut seen))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_sessions::providers::codex::CodexSource;

    #[test]
    fn finds_a_codex_rollout_by_session_id_and_rejects_bad_ids() {
        let home = std::env::temp_dir().join(format!("locate-codex-{}", std::process::id()));
        let day = home.join(".codex/sessions/2026/10/03");
        fs::create_dir_all(&day).unwrap();
        let file = day.join("rollout-2026-10-03T20-01-56-01a1022d-c6ff.jsonl");
        fs::write(&file, "{}").unwrap();
        assert_eq!(
            session_file(&CodexSource, &home, "01a1022d-c6ff"),
            Some(file)
        );
        assert_eq!(session_file(&CodexSource, &home, "missing-id"), None);
        assert_eq!(session_file(&CodexSource, &home, "../x"), None);
        fs::remove_dir_all(&home).ok();
    }
}

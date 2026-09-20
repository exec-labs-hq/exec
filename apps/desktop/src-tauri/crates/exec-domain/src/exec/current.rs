//! Immutable-revision reads and trusted active-worktree discovery.

use super::*;

pub fn current_revision_dir(root: &Path, slug: &str) -> io::Result<PathBuf> {
    let base = root.join(".exec").join(GOALS_DIR).join(slug);
    let pointer = fs::read_to_string(base.join("current.json"))?;
    #[derive(Deserialize)]
    struct Pointer {
        #[serde(rename = "planRevisionId")]
        plan_revision_id: String,
    }
    let pointer: Pointer = serde_json::from_str(&pointer)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    if pointer.plan_revision_id.is_empty()
        || pointer.plan_revision_id.len() > 128
        || !pointer
            .plan_revision_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "unsafe plan revision id",
        ));
    }
    Ok(base.join("revisions").join(pointer.plan_revision_id))
}

pub fn confirmed_plan_path(root: &Path, slug: &str) -> io::Result<PathBuf> {
    let revision_dir = current_revision_dir(root, slug)?;
    let manifest_raw = fs::read(revision_dir.join("manifest.json"))?;
    let manifest: Manifest = serde_json::from_slice(&manifest_raw)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    let member = manifest
        .members
        .iter()
        .find(|member| member.kind == "plan" && member.logical_path == "plan.md")
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "missing plan document"))?;
    if !valid_logical_path(&member.logical_path) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "unsafe logical path",
        ));
    }
    Ok(revision_dir.join(&member.logical_path))
}

/// Read the active revision named by `current.json` and its document bodies.
pub fn read_current(root: &Path, slug: &str) -> io::Result<(Manifest, Vec<String>)> {
    let revision_dir = current_revision_dir(root, slug)?;
    let manifest_raw = fs::read(revision_dir.join("manifest.json"))?;
    let manifest: Manifest = serde_json::from_slice(&manifest_raw)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    let mut bodies = Vec::with_capacity(manifest.members.len());
    for member in &manifest.members {
        if !valid_logical_path(&member.logical_path) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "unsafe logical path",
            ));
        }
        bodies.push(fs::read_to_string(revision_dir.join(&member.logical_path))?);
    }
    Ok((manifest, bodies))
}

/// The plan directory in `root` that belongs to `plan_id`, when that can be
/// established without guessing.
///
/// The bindings table stores no slug, and the renderer needs one to read the
/// plan's files. An exact manifest match is preferred. Failing that, a worktree
/// holding exactly one plan directory is unambiguous by construction - which is
/// the ordinary case, because a plan worktree is created for one plan.
///
/// Returns `None` rather than guessing when several plans share a worktree and
/// none identifies itself, because a wrong slug would read another plan's files.
pub fn resolve_plan_slug(root: &Path, plan_id: &str) -> Option<String> {
    let entries = fs::read_dir(root.join(".exec").join(GOALS_DIR)).ok()?;
    let mut candidates = Vec::new();
    for entry in entries.flatten().take(MAX_DOCUMENTS) {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() || file_type.is_symlink() {
            continue;
        }
        let Some(slug) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if !valid_slug(&slug) {
            continue;
        }
        if let Ok((manifest, _)) = read_current(root, &slug) {
            if manifest.slug == slug && manifest.plan_id == plan_id {
                return Some(slug);
            }
        }
        candidates.push(slug);
    }
    match candidates.len() {
        1 => candidates.pop(),
        _ => None,
    }
}

/// Best-effort scan of a bounded, trusted local worktree set. Malformed,
/// incomplete, or inaccessible plans are ignored so a single stale checkout
/// cannot prevent recovery for every other active thread.
pub fn scan_active_worktrees(threads: &[Thread]) -> Vec<RecoveredBinding> {
    let mut discovered = Vec::new();
    for thread in threads {
        let root = Path::new(&thread.worktree_path);
        let goals_dir = root.join(".exec").join(GOALS_DIR);
        let Ok(entries) = fs::read_dir(goals_dir) else {
            continue;
        };
        for entry in entries.flatten().take(MAX_DOCUMENTS) {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if !file_type.is_dir() || file_type.is_symlink() {
                continue;
            }
            let Some(slug) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            if !valid_slug(&slug) {
                continue;
            }
            let Ok((manifest, _)) = read_current(root, &slug) else {
                continue;
            };
            if manifest.slug != slug || manifest.plan_id.is_empty() || manifest.plan_id.len() > 128
            {
                continue;
            }
            discovered.push(RecoveredBinding {
                plan_id: manifest.plan_id,
                slug,
                thread_id: thread.id.clone(),
                worktree_path: thread.worktree_path.clone(),
            });
        }
    }
    discovered
}

pub fn unambiguous_bindings(candidates: Vec<RecoveredBinding>) -> Vec<RecoveredBinding> {
    let mut occurrences = HashMap::<String, usize>::new();
    for candidate in &candidates {
        *occurrences.entry(candidate.plan_id.clone()).or_default() += 1;
    }
    candidates
        .into_iter()
        .filter(|candidate| occurrences.get(&candidate.plan_id) == Some(&1))
        .collect()
}

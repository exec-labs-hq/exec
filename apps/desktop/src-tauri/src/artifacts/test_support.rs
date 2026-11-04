//! Shared fixtures for artifact tests.
use std::collections::BTreeMap;
use std::path::PathBuf;

use super::files::ArtifactGrant;

/// A fresh, canonical temp worktree and a grant covering exactly it.
pub(crate) fn grant(name: &str) -> (PathBuf, ArtifactGrant) {
    let dir = std::env::temp_dir().join(format!(
        "exec-artifacts-test-{}-{name}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let worktree = dir.canonicalize().unwrap();
    let grant = ArtifactGrant {
        thread_id: "thread-1".to_owned(),
        roots: vec![worktree.to_string_lossy().into_owned()],
        worktree: worktree.clone(),
        read_only: false,
    };
    (worktree, grant)
}

pub(crate) fn files(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs
        .iter()
        .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
        .collect()
}

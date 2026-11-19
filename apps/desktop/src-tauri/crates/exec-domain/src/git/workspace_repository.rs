use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::operation::process::ProcessFailureKind;
use crate::reliability::ServiceError;

use super::workspace_process::{checked_output, invalid_input, io, output, run};
use super::workspace_types::WorkspaceSnapshot;

pub(super) enum WorkspaceRoot {
    Repository(PathBuf),
    Folder(PathBuf),
}

pub(super) async fn inspect_root(root: &Path) -> Result<WorkspaceRoot, ServiceError> {
    let requested = directory(root).await?;
    match output(&requested, &["rev-parse", "--show-toplevel"]).await {
        Ok(value) => {
            let actual = checked_output(value)?;
            let actual = directory(Path::new(actual.trim_end_matches(['\n', '\r']))).await?;
            if actual != requested {
                return Err(invalid_input(
                    "Choose the repository root to use source control.",
                ));
            }
            Ok(WorkspaceRoot::Repository(requested))
        }
        Err(failure) => {
            let plain = failure.kind == ProcessFailureKind::Exit
                && failure.output.as_ref().is_some_and(|value| {
                    value.exit_code == Some(128) && value.stderr.contains("not a git repository")
                });
            if !plain {
                return Err(*failure.error);
            }
            // A malformed Git folder or a parent repository must never become
            // an Initialize prompt, even when Git cannot read its metadata.
            for ancestor in requested.ancestors() {
                match io(tokio::fs::symlink_metadata(ancestor.join(".git"))).await {
                    Ok(_) => return Err(invalid_input("Git information exists for this folder but could not be read. Check the repository before continuing.")),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(_) => return Err(invalid_input("This folder could not be inspected. Check its access and try again.")),
                }
            }
            Ok(WorkspaceRoot::Folder(requested))
        }
    }
}

pub(super) async fn directory(root: &Path) -> Result<PathBuf, ServiceError> {
    let path = io(tokio::fs::canonicalize(root))
        .await
        .map_err(|_| invalid_input("Choose an existing project folder."))?;
    if !io(tokio::fs::metadata(&path))
        .await
        .map_err(|_| invalid_input("The project folder could not be read."))?
        .is_dir()
    {
        return Err(invalid_input("Choose an existing project folder."));
    }
    Ok(path)
}

pub(super) async fn folder_revision(root: &Path) -> Result<String, ServiceError> {
    let metadata = io(tokio::fs::metadata(root))
        .await
        .map_err(|_| invalid_input("The project folder is no longer available."))?;
    Ok(folder_revision_for(root, &metadata))
}

pub(super) fn folder_revision_for(root: &Path, metadata: &std::fs::Metadata) -> String {
    let mut hash = Sha256::new();
    hash.update(b"exec-source-control-folder-v1\0");
    hash.update(root.as_os_str().as_encoded_bytes());
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        hash.update(metadata.dev().to_le_bytes());
        hash.update(metadata.ino().to_le_bytes());
    }
    if let Ok(created) = metadata.created() {
        if let Ok(stamp) = created.duration_since(std::time::UNIX_EPOCH) {
            hash.update(stamp.as_nanos().to_le_bytes());
        }
    }
    format!("{:x}", hash.finalize())
}

pub(super) async fn folder_snapshot(root: &Path) -> Result<WorkspaceSnapshot, ServiceError> {
    Ok(WorkspaceSnapshot {
        is_repository: false,
        has_remote: false,
        revision: folder_revision(root).await?,
        branch: None,
        head: None,
        upstream: None,
        ahead: 0,
        behind: 0,
        files: Vec::new(),
        branches: Vec::new(),
        commits: Vec::new(),
        stashes: Vec::new(),
        operation: None,
    })
}

pub(super) async fn default_push_remote(
    root: &Path,
    branch_ref: &str,
) -> Result<String, ServiceError> {
    let raw = run(root, &["remote"]).await?;
    let remotes: Vec<&str> = raw
        .lines()
        .map(str::trim)
        .filter(|r| !r.is_empty())
        .collect();
    if remotes.is_empty() {
        return Err(ServiceError::new(
            "remote_required",
            "Add a Git remote before syncing. You can still stage and commit changes on this device.",
            false,
        ));
    }
    if let Some(short) = branch_ref.strip_prefix("refs/heads/") {
        if let Some(configured) =
            git_config_get(root, &format!("branch.{short}.pushRemote")).await?
        {
            if remotes.contains(&configured.as_str()) {
                return Ok(configured);
            }
        }
    }
    if let Some(configured) = git_config_get(root, "remote.pushDefault").await? {
        if remotes.contains(&configured.as_str()) {
            return Ok(configured);
        }
    }
    if remotes.contains(&"origin") {
        return Ok("origin".to_owned());
    }
    if remotes.len() == 1 {
        return Ok(remotes[0].to_owned());
    }
    Err(invalid_input(
        "Multiple Git remotes are configured without origin. Set remote.pushDefault before publishing this branch.",
    ))
}

async fn git_config_get(root: &Path, key: &str) -> Result<Option<String>, ServiceError> {
    match output(root, &["config", "--get", key]).await {
        Ok(result) => {
            let text = checked_output(result)?;
            let trimmed = text.trim();
            Ok((!trimmed.is_empty()).then(|| trimmed.to_owned()))
        }
        Err(failure)
            if failure.kind == ProcessFailureKind::Exit
                && failure.output.as_ref().and_then(|o| o.exit_code) == Some(1) =>
        {
            Ok(None)
        }
        Err(failure) => Err(*failure.error),
    }
}

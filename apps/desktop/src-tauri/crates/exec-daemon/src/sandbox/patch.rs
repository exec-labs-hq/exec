//! Export a bounded patch using detached Git metadata and a private file snapshot.

use std::ffi::OsStr;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use exec_domain::common::bounded_command::run_bounded;

use super::output_fs::{CopyBudget, Directory};
use super::workspace::{baseline_dir, baseline_git_dir, git_cmd, git_words, BASE_REF, GIT_TIMEOUT};

const MAX_PATCH_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PatchExportOutcome {
    Clean,
    Exported(PathBuf),
    Truncated,
}

pub fn export_bounded_patch(
    workspace: &Path,
    exports_root: &Path,
    run_id: &str,
) -> Result<PatchExportOutcome, String> {
    let baseline = baseline_git_dir(workspace).map_err(|_| "sandbox baseline is missing")?;
    let source =
        Directory::open(workspace, false).map_err(|_| "sandbox workspace is unavailable")?;
    let staging = tempfile::Builder::new()
        .prefix(".export-")
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir_in(baseline_dir(workspace).map_err(|_| "sandbox scratch is missing")?)
        .map_err(|_| "could not stage sandbox export")?;
    let snapshot = staging.path().join("snapshot");
    let destination =
        Directory::open(&snapshot, true).map_err(|_| "could not open sandbox staging")?;
    CopyBudget::new()
        .copy(&source, &destination, true, &exclude_from_patch)
        .map_err(|_| "could not copy the bounded sandbox workspace")?;

    let command = || {
        let mut git = git_cmd(&snapshot);
        git.arg("--git-dir")
            .arg(&baseline)
            .arg("--work-tree")
            .arg(&snapshot)
            .env("GIT_INDEX_FILE", staging.path().join("index"));
        git
    };
    git_words(
        command(),
        &["read-tree", BASE_REF],
        "could not read sandbox baseline",
    )?;
    // The isolated index records additions and deletions, including work already committed
    // inside the sandbox, while Git only reads metadata created by the host.
    git_words(
        command(),
        &[
            "add",
            "-A",
            "--",
            ".",
            ":(exclude).exec/studio",
            ":(exclude).exec/memory",
            ":(exclude).mcp.json",
            ":(exclude).exec/runs",
        ],
        "could not stage sandbox changes",
    )?;
    let mut diff = command();
    diff.args([
        "diff",
        "--cached",
        "--binary",
        "--no-ext-diff",
        "--no-textconv",
        BASE_REF,
        "--",
    ]);
    let diff = run_bounded(diff, GIT_TIMEOUT, MAX_PATCH_BYTES).map_err(|_| "git diff failed")?;
    if diff.timed_out || (!diff.is_success() && !diff.truncated) {
        return Err("git diff exited with error".into());
    }
    if diff.truncated {
        return Ok(PatchExportOutcome::Truncated);
    }
    if diff.stdout.is_empty() {
        return Ok(PatchExportOutcome::Clean);
    }
    let run_dir = exports_root.join(super::safe_path_component(run_id));
    let destination =
        Directory::open(&run_dir, true).map_err(|_| "could not create sandbox export directory")?;
    destination
        .write_atomic(OsStr::new("changes.patch"), 0o600, |file| {
            file.write_all(&diff.stdout)
        })
        .map_err(|_| "could not persist sandbox patch")?;
    Ok(PatchExportOutcome::Exported(run_dir.join("changes.patch")))
}

fn exclude_from_patch(relative: &Path) -> bool {
    relative
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case(".git"))
        || [".exec/studio", ".exec/memory", ".mcp.json", ".exec/runs"]
            .iter()
            .any(|path| relative == Path::new(path))
}

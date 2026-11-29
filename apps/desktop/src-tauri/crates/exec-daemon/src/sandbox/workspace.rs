//! Self-contained Git clone materialization and host-owned baseline verification.

use std::ffi::OsStr;
use std::fs;
use std::io::{self, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use exec_domain::common::bounded_command::run_bounded;
use exec_domain::repository_operations::valid_branch_name;
use exec_domain::sessions::worker::CancelToken;

use super::output_fs::Directory;
pub use super::patch::{export_bounded_patch, PatchExportOutcome};

pub(super) const GIT_TIMEOUT: Duration = Duration::from_secs(90);
const STATUS_MAX_BYTES: usize = 256 * 1024;
const BASELINE: &str = "baseline";
pub(super) const BASE_REF: &str = "refs/exec/sandbox-base";

pub(super) fn git_cmd(cwd: &Path) -> Command {
    let mut command = Command::new("git");
    command
        .current_dir(cwd)
        .env_clear()
        .envs(std::env::var_os("PATH").map(|path| ("PATH", path)))
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_ATTR_NOSYSTEM", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.attributesFile=/dev/null",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.protectHFS=true",
            "-c",
            "core.protectNTFS=true",
        ]);
    command
}

fn git_ok(mut command: Command, args: &[&OsStr], failure: &'static str) -> Result<(), String> {
    command.args(args);
    if !run_bounded(command, GIT_TIMEOUT, STATUS_MAX_BYTES).is_ok_and(|output| output.is_success())
    {
        return Err(failure.into());
    }
    Ok(())
}

pub(super) fn git_words(
    command: Command,
    args: &[&str],
    failure: &'static str,
) -> Result<(), String> {
    git_ok(
        command,
        &args.iter().map(OsStr::new).collect::<Vec<_>>(),
        failure,
    )
}

fn validate_base(base: &str) -> bool {
    matches!(base.len(), 40 | 64)
        && base
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
}

pub(super) fn baseline_dir(workspace: &Path) -> io::Result<&Path> {
    workspace
        .parent()
        .ok_or_else(|| io::ErrorKind::InvalidInput.into())
}

pub(super) fn require_baseline(workspace: &Path) -> io::Result<()> {
    Directory::open(workspace, false)?;
    let parent = baseline_dir(workspace)?;
    Directory::open(&parent.join(BASELINE), false)?;
    Directory::open(parent, false)?.read_small("baseline-ready", 256)?;
    Ok(())
}

pub(super) fn baseline_git_dir(workspace: &Path) -> io::Result<std::path::PathBuf> {
    require_baseline(workspace)?;
    Ok(baseline_dir(workspace)?.join(BASELINE))
}

pub fn materialize_isolated_clone(
    repo_path: &Path,
    scratch_workspace: &Path,
    branch: &str,
    base_sha: &str,
    cancel: &CancelToken,
) -> Result<(), String> {
    materialize_clone(repo_path, scratch_workspace, branch, base_sha, cancel, None)
}

pub(super) fn materialize_clone(
    repo_path: &Path,
    scratch_workspace: &Path,
    branch: &str,
    base_sha: &str,
    cancel: &CancelToken,
    parent_seed: Option<&Path>,
) -> Result<(), String> {
    if cancel.is_cancelled() {
        return Err("cancelled".into());
    }
    if !valid_branch_name(branch) || !validate_base(base_sha) {
        return Err("invalid sandbox branch or base commit".into());
    }
    let parent = baseline_dir(scratch_workspace).map_err(|_| "invalid sandbox workspace path")?;
    let scratch_root = parent.parent().ok_or("invalid scratch directory")?;
    let root = Directory::open(scratch_root, true)
        .map_err(|_| "failed to create sandbox scratch directory")?;
    match parent.symlink_metadata() {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        _ => return Err("sandbox scratch already exists and was preserved".into()),
    }
    let staged = tempfile::Builder::new()
        .prefix(".prepare-")
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir_in(scratch_root)
        .map_err(|_| "could not stage sandbox workspace")?;
    let repo = repo_path
        .canonicalize()
        .map_err(|_| "repository path is unavailable")?;
    let staged_workspace = staged.path().join("workspace");
    let baseline = staged.path().join(BASELINE);
    Directory::open(&baseline, true).map_err(|_| "could not create sandbox baseline")?;
    let object_format = if base_sha.len() == 64 {
        "--object-format=sha256"
    } else {
        "--object-format=sha1"
    };
    git_words(
        git_cmd(&baseline),
        &["init", "--bare", "--template=", object_format],
        "could not initialize sandbox baseline",
    )?;
    git_ok(
        git_cmd(&baseline),
        &[
            OsStr::new("fetch"),
            OsStr::new("--depth=1"),
            OsStr::new("--no-tags"),
            OsStr::new("--"),
            repo.as_os_str(),
            OsStr::new(base_sha),
        ],
        "could not fetch sandbox baseline",
    )?;
    git_words(
        git_cmd(&baseline),
        &["update-ref", BASE_REF, base_sha],
        "could not record sandbox baseline",
    )?;
    if cancel.is_cancelled() {
        return Err("cancelled".into());
    }
    let clone_source = if parent_seed.is_some() {
        git_words(
            git_cmd(&baseline),
            &["update-ref", "refs/heads/sandbox-base", base_sha],
            "could not publish the worker's trusted baseline to its clone",
        )?;
        &baseline
    } else {
        &repo
    };
    git_ok(
        git_cmd(staged.path()),
        &[
            OsStr::new("clone"),
            OsStr::new("--no-hardlinks"),
            OsStr::new("--local"),
            OsStr::new("--no-checkout"),
            OsStr::new("--template="),
            OsStr::new("--"),
            clone_source.as_os_str(),
            staged_workspace.as_os_str(),
        ],
        "git clone for sandbox workspace failed",
    )?;
    git_words(
        git_cmd(&staged_workspace),
        &["remote", "remove", "origin"],
        "could not remove sandbox repository origin",
    )?;
    let git_dir = staged_workspace.join(".git");
    if git_dir
        .join("objects/info/alternates")
        .symlink_metadata()
        .is_ok()
    {
        return Err("sandbox workspace must not contain git object alternates".into());
    }
    if let Some(source) = parent_seed {
        super::worker::seed_worker_checkout(source, &staged_workspace, branch, base_sha)?;
    } else {
        git_words(
            git_cmd(&staged_workspace),
            &["checkout", "-B", branch, base_sha],
            "git checkout of sandbox base failed",
        )?;
        super::settlement::copy_exec_outputs(&repo, &staged_workspace)
            .map_err(|_| "could not seed sandbox files")?;
    }
    let info = Directory::open(&git_dir.join("info"), true)
        .map_err(|_| "could not prepare sandbox Git metadata")?;
    info.write_atomic(OsStr::new("exclude"), 0o600, |file| {
        file.write_all(b".exec/studio/\n.exec/memory/\n.mcp.json\n")
    })
    .map_err(|_| "could not record sandbox Git exclusions")?;
    let marker = Directory::open(staged.path(), false)
        .map_err(|_| "could not open sandbox workspace staging")?;
    marker
        .write_atomic(OsStr::new("baseline-ready"), 0o600, |file| {
            writeln!(file, "{branch}\n{base_sha}")
        })
        .map_err(|_| "could not record sandbox workspace baseline")?;
    if cancel.is_cancelled() {
        return Err("cancelled".into());
    }
    fs::rename(staged.path(), parent).map_err(|_| "could not publish sandbox workspace")?;
    root.sync()
        .map_err(|_| "could not make sandbox workspace durable".into())
}

pub fn verify_isolated_clone(scratch_workspace: &Path, branch: &str, base_sha: &str) -> bool {
    let Ok(parent) = baseline_dir(scratch_workspace) else {
        return false;
    };
    if require_baseline(scratch_workspace).is_err() {
        return false;
    }
    let matches = Directory::open(parent, false)
        .and_then(|root| root.read_small("baseline-ready", 256))
        .is_ok_and(|marker| marker == format!("{branch}\n{base_sha}\n"));
    matches
        && Directory::open(&scratch_workspace.join(".git"), false)
            .and_then(|git| git.read_small("HEAD", 256))
            .is_ok_and(|head| head == format!("ref: refs/heads/{branch}\n"))
}

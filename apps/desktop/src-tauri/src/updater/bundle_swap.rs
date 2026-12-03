//! Extraction, macOS codesign continuity verification, atomic swap, and relaunch.

use std::io;
use std::path::{Path, PathBuf};
use std::process::{Output, Stdio};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use super::installability::verify_edition_continuity;
#[cfg(target_os = "macos")]
use super::installability::{parse_codesign_display, verify_codesign_continuity};
use super::installer::{create_private_dir, vf, InstallCancel, InstallStepError};

async fn run_tool(bin: &str, flags: &[&str], paths: &[&Path], secs: u64) -> Option<Output> {
    let mut cmd = tokio::process::Command::new(bin);
    cmd.args(flags)
        .args(paths)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    tokio::time::timeout(Duration::from_secs(secs), cmd.output())
        .await
        .ok()?
        .ok()
}

pub(crate) async fn extract_and_verify_bundle(
    archive_path: &Path,
    staging_dir: &Path,
    current_app: &Path,
    cancel: &InstallCancel,
) -> Result<PathBuf, InstallStepError> {
    let extract_dir = staging_dir.join("extracted");
    create_private_dir(&extract_dir).map_err(|_| vf("mkdir_failed"))?;
    let ok = run_tool(
        "/usr/bin/ditto",
        &["-x", "-k"],
        &[archive_path, &extract_dir],
        60,
    )
    .await
    .is_some_and(|o| o.status.success());
    if !ok {
        return Err(vf("ditto_failed"));
    }
    if cancel.is_cancelled() {
        return Err(InstallStepError::Cancelled);
    }
    let staged = locate_single_app(&extract_dir).ok_or_else(|| vf("invalid_bundle_layout"))?;
    verify_edition_continuity(&staged, crate::oss::is_oss_mode()).map_err(vf)?;
    verify_macos_signature(current_app, &staged).await?;
    Ok(staged)
}

fn locate_single_app(extract_dir: &Path) -> Option<PathBuf> {
    let mut apps = Vec::new();
    for entry in std::fs::read_dir(extract_dir).ok()? {
        let entry = entry.ok()?;
        let ft = entry.file_type().ok()?;
        if ft.is_symlink() {
            return None;
        }
        let p = entry.path();
        if ft.is_dir()
            && p.extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("app"))
        {
            apps.push(p);
        }
    }
    let app = (apps.len() == 1).then(|| apps.pop()).flatten()?;
    app.join("Contents").join("MacOS").is_dir().then_some(app)
}

#[cfg(target_os = "macos")]
async fn verify_macos_signature(
    current_app: &Path,
    staged_app: &Path,
) -> Result<(), InstallStepError> {
    let ok = run_tool(
        "/usr/bin/codesign",
        &["--verify", "--deep", "--strict"],
        &[staged_app],
        30,
    )
    .await
    .is_some_and(|o| o.status.success());
    if !ok {
        return Err(vf("codesign_verify_failed"));
    }
    let staged = inspect_codesign(staged_app)
        .await
        .ok_or_else(|| vf("inspect_failed"))?;
    let current = inspect_codesign(current_app).await;
    verify_codesign_continuity(current.as_ref(), &staged).map_err(vf)
}

#[cfg(not(target_os = "macos"))]
async fn verify_macos_signature(_current: &Path, _staged: &Path) -> Result<(), InstallStepError> {
    Err(vf("unsupported_platform"))
}

#[cfg(target_os = "macos")]
async fn inspect_codesign(app: &Path) -> Option<super::installability::CodesignIdentity> {
    let out = run_tool(
        "/usr/bin/codesign",
        &["--display", "--verbose=4"],
        &[app],
        15,
    )
    .await?;
    if !out.status.success() {
        return None;
    }
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stderr),
        String::from_utf8_lossy(&out.stdout)
    );
    Some(parse_codesign_display(&text))
}

pub(crate) async fn strip_quarantine(staged_app: &Path) {
    let _ = run_tool(
        "/usr/bin/xattr",
        &["-dr", "com.apple.quarantine"],
        &[staged_app],
        15,
    )
    .await;
}

pub(crate) fn swap_bundle_with_rollback(target_app: &Path, staged_app: &Path) -> io::Result<()> {
    let parent = target_app
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing parent"))?;
    let name = target_app
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Exec.app");
    let rollback = parent.join(format!(".{name}.rollback-{}", std::process::id()));
    if std::fs::symlink_metadata(&rollback).is_ok() {
        let _ = std::fs::remove_dir_all(&rollback);
    }
    std::fs::rename(target_app, &rollback)?;
    if let Err(err) = std::fs::rename(staged_app, target_app) {
        let _ = std::fs::rename(&rollback, target_app);
        return Err(err);
    }
    let _ = std::fs::remove_dir_all(&rollback);
    Ok(())
}

pub(crate) fn relaunch_and_exit(app: &AppHandle, target_app: &Path) {
    if app
        .try_state::<std::sync::Arc<crate::daemon_supervisor::DaemonSupervisor>>()
        .is_some_and(|supervisor| !supervisor.reserve_update_relaunch())
    {
        return;
    }
    if let Some(lock) = app.try_state::<crate::instance_lock::InstanceLock>() {
        lock.release();
    }
    let mut cmd = std::process::Command::new("/usr/bin/open");
    cmd.arg("-n")
        .arg(target_app)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Ok(mut child) = cmd.spawn() {
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline && child.try_wait().ok().flatten().is_none() {
            std::thread::sleep(Duration::from_millis(20));
        }
    } else {
        tracing::error!(target: "updater", "relaunch spawn failed");
    }
    crate::metrics::persist_pending();
    app.exit(0);
}

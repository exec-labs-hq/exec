//! On-disk layout for the verified `motion3d-v1` component: digest-keyed directories, an atomic `current`
//! pointer, read-only files, stale staging sweeps, and discard for self-healing.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use exec_domain::reliability::ServiceError;

use super::motion3d_component::{err_unavail, invalidate_cache, verify_and_extract, MOTION3D_ABI};

const STAGING_PREFIX: &str = ".staging-";
const POINTER: &str = "current";
pub(super) const STALE_STAGING_AGE: Duration = Duration::from_secs(600);

struct StagingGuard(PathBuf, bool);
impl Drop for StagingGuard {
    fn drop(&mut self) {
        if self.1 {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

fn parent_of(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("components").join("motion3d")
}
fn dir_name(digest: &str) -> String {
    format!("{MOTION3D_ABI}-{digest}")
}
fn valid_dir_name(name: &str) -> bool {
    name.strip_prefix(&format!("{MOTION3D_ABI}-"))
        .is_some_and(|d| d.len() == 16 && d.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
}

fn ensure_private_dir(path: &Path) -> Result<(), ServiceError> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() && !m.file_type().is_symlink() => Ok(()),
        Ok(_) => Err(err_unavail(
            "Component parent is not a regular directory.",
            false,
        )),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let mut b = fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                b.mode(0o700);
            }
            b.create(path)
                .map_err(|_| err_unavail("Could not create component directory.", false))
        }
        Err(_) => Err(err_unavail("Could not inspect component directory.", false)),
    }
}

/// Installed bundle named by the atomic `current` pointer, if it points at a regular digest-named directory.
pub(super) fn current_dir(app_data_dir: &Path) -> Option<PathBuf> {
    let parent = parent_of(app_data_dir);
    let name = fs::read_to_string(parent.join(POINTER)).ok()?;
    let name = name.trim();
    let dir = parent.join(name);
    (valid_dir_name(name)
        && dir
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink()))
    .then_some(dir)
}

/// Removes `.staging-*` directories older than `min_age` left behind by crashed stagers.
pub(super) fn sweep_staging(parent: &Path, min_age: Duration) {
    let Ok(entries) = fs::read_dir(parent) else {
        return;
    };
    for entry in entries.flatten() {
        let stale = entry
            .file_name()
            .to_string_lossy()
            .starts_with(STAGING_PREFIX)
            && entry
                .metadata()
                .and_then(|m| m.modified())
                .is_ok_and(|t| SystemTime::now().duration_since(t).unwrap_or_default() >= min_age);
        if stale {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

/// Drops a corrupt bundle (and the pointer to it) so the next ensure re-stages from the configured source.
pub(super) fn discard(app_data_dir: &Path, dest: &Path) {
    invalidate_cache();
    let _ = fs::remove_file(parent_of(app_data_dir).join(POINTER));
    let _ = fs::remove_dir_all(dest);
}

fn write_pointer(parent: &Path, name: &str) -> Result<(), ServiceError> {
    let tmp = parent.join(format!("{POINTER}.tmp-{}", uuid::Uuid::new_v4()));
    fs::write(&tmp, name).map_err(|_| err_unavail("Could not write component pointer.", false))?;
    fs::rename(&tmp, parent.join(POINTER)).map_err(|_| {
        let _ = fs::remove_file(&tmp);
        err_unavail("Could not publish component pointer.", false)
    })
}

pub(super) fn commit_bundle(
    app_data_dir: &Path,
    manifest_raw: &[u8],
    digest: &str,
    payloads: Vec<(&'static str, Vec<u8>)>,
    started: Instant,
) -> Result<PathBuf, ServiceError> {
    let (components, parent) = (app_data_dir.join("components"), parent_of(app_data_dir));
    for dir in [app_data_dir, &components, &parent] {
        ensure_private_dir(dir)?;
    }
    sweep_staging(&parent, STALE_STAGING_AGE);
    let staging = parent.join(format!("{STAGING_PREFIX}{}", uuid::Uuid::new_v4()));
    ensure_private_dir(&staging)?;
    let mut guard = StagingGuard(staging.clone(), true);
    for (name, bytes) in std::iter::once(("manifest.json", manifest_raw))
        .chain(payloads.iter().map(|(n, b)| (*n, b.as_slice())))
    {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o444)
                .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
        }
        opts.open(staging.join(name))
            .and_then(|mut f| f.write_all(bytes).and_then(|()| f.sync_all()))
            .map_err(|_| err_unavail("Could not write staged file.", false))?;
    }
    verify_and_extract(&staging, None)?;
    let name = dir_name(digest);
    let dest = parent.join(&name);
    if let Err(rename_err) = fs::rename(&staging, &dest) {
        // Another stager may have published the same digest first; adopt it only if it fully verifies, else replace it.
        if verify_and_extract(&dest, None).is_err() {
            invalidate_cache();
            fs::remove_dir_all(&dest)
                .map_err(|_| err_unavail("Could not replace corrupt 3D component.", false))?;
            fs::rename(&staging, &dest)
                .map_err(|_| err_unavail("Could not publish staged 3D component.", false))?;
        } else {
            tracing::debug!(target: "studio-motion3d", error = %rename_err, "adopted concurrently published motion3d component");
        }
    }
    guard.1 = false;
    let _ = fs::remove_dir_all(&staging);
    write_pointer(&parent, &name)?;
    if let Ok(entries) = fs::read_dir(&parent) {
        for entry in entries.flatten() {
            let n = entry.file_name().to_string_lossy().into_owned();
            if n != name && (valid_dir_name(&n) || n == MOTION3D_ABI) {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }
    exec_domain::fs::sync_parent_directory(&parent);
    exec_runtime_metrics::inc(
        exec_runtime_metrics::VIDEO_MOTION3D_EVENTS_TOTAL,
        &[("event", "component_staged")],
    );
    exec_runtime_metrics::observe(
        exec_runtime_metrics::VIDEO_MOTION3D_STAGE_DURATION_SECONDS,
        started.elapsed().as_secs_f64(),
        &[("stage", "component_verify")],
    );
    tracing::info!(target: "studio-motion3d", abi = MOTION3D_ABI, "staged verified motion3d component");
    Ok(dest)
}

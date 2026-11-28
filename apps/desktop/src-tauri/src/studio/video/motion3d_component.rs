//! Optional verified `motion3d-v1` runtime component staging and Ed25519/SHA-256 verification.
#[path = "motion3d_component_stage.rs"]
mod stage;
#[path = "motion3d_component_verify.rs"]
mod verify;

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;

use exec_domain::lifecycle_switch::{self, MOTION_3D};
use exec_domain::reliability::ServiceError;

pub(super) use stage::{invalidate_cache, verify_and_extract};
pub(super) use verify::err_unavail;

use stage::{local_source_dir, source_digest, stage_from_local_dir, stage_from_remote, warm};
use verify::runtime_mime;
#[cfg(test)]
use verify::{parse_and_verify_manifest_with, trusted_keys, RELEASE_PUBKEY};

pub(crate) const MOTION3D_ABI: &str = "motion3d-v1";

static ASYNC_STAGE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static SYNC_STAGE_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn check_enabled() -> Result<(), ServiceError> {
    if !lifecycle_switch::enabled(MOTION_3D) {
        exec_runtime_metrics::inc(
            exec_runtime_metrics::VIDEO_MOTION3D_EVENTS_TOTAL,
            &[("event", "refused")],
        );
        tracing::warn!(target: "studio-motion3d", "motion3d disabled by lifecycle switch");
        return Err(ServiceError::new(
            "refused",
            "3D scenes are currently disabled.",
            false,
        ));
    }
    Ok(())
}

#[allow(dead_code)]
pub(crate) async fn ensure_component(app_data_dir: &Path) -> Result<PathBuf, ServiceError> {
    check_enabled()?;
    ensure_component_inner(app_data_dir).await
}

async fn ensure_component_inner(app_data_dir: &Path) -> Result<PathBuf, ServiceError> {
    let want = source_digest();
    if let Some(dir) = warm(app_data_dir, want.as_deref()) {
        return Ok(dir);
    }
    let _guard = ASYNC_STAGE_LOCK.lock().await;
    if let Some(dir) = warm(app_data_dir, want.as_deref()) {
        return Ok(dir);
    }
    let started = Instant::now();
    if std::env::var("EXEC_MOTION3D_COMPONENT_DIR").is_ok_and(|v| !v.trim().is_empty()) {
        if let Some(src) = local_source_dir() {
            return stage_from_local_dir(app_data_dir, &src, started);
        }
    }
    if let Ok(url) = std::env::var("EXEC_MOTION3D_COMPONENT_URL") {
        if !url.trim().is_empty() {
            return stage_from_remote(app_data_dir, url.trim(), started).await;
        }
    }
    stage_from_local_dir(
        app_data_dir,
        &local_source_dir()
            .ok_or_else(|| err_unavail("3D motion runtime component is not installed.", true))?,
        started,
    )
}

/// A hash mismatch on an installed bundle discards it so the next attempt re-stages from the source.
fn heal_if_corrupt(app_data_dir: &Path, dest: &Path, err: &ServiceError) -> bool {
    let corrupt = err.code == "unavailable" && !err.retryable;
    if corrupt {
        super::motion3d_store::discard(app_data_dir, dest);
    }
    corrupt
}

pub(crate) async fn ensure_and_read_runtime_file(
    app_data_dir: &Path,
    file_name: &str,
) -> Result<(&'static str, Vec<u8>), ServiceError> {
    check_enabled()?;
    let _ = runtime_mime(file_name)?;
    let dest = ensure_component_inner(app_data_dir).await?;
    match verify_and_extract(&dest, Some(file_name)) {
        Err(e) if heal_if_corrupt(app_data_dir, &dest, &e) => {
            let dest = ensure_component_inner(app_data_dir).await?;
            verify_and_extract(&dest, Some(file_name))?
                .ok_or_else(|| err_unavail("3D runtime file missing.", false))
        }
        other => other?.ok_or_else(|| err_unavail("3D runtime file missing.", false)),
    }
}

pub(crate) fn read_verified_from_dir(
    component_dir: &Path,
    file_name: &str,
) -> Result<(&'static str, Vec<u8>), ServiceError> {
    check_enabled()?;
    let _ = runtime_mime(file_name)?;
    verify_and_extract(component_dir, Some(file_name))?
        .ok_or_else(|| err_unavail("3D runtime file missing.", false))
}

pub(crate) fn read_verified_runtime_file(
    app_data_dir: &Path,
    file_name: &str,
) -> Result<(&'static str, Vec<u8>), ServiceError> {
    check_enabled()?;
    let _ = runtime_mime(file_name)?;
    let want = source_digest();
    for attempt in 0..2 {
        let dest = match warm(app_data_dir, want.as_deref()) {
            Some(dir) => dir,
            None => {
                let _guard = SYNC_STAGE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
                match warm(app_data_dir, want.as_deref()) {
                    Some(dir) => dir,
                    None => stage_from_local_dir(
                        app_data_dir,
                        &local_source_dir().ok_or_else(|| {
                            err_unavail("3D motion runtime component is not installed.", true)
                        })?,
                        Instant::now(),
                    )?,
                }
            }
        };
        match verify_and_extract(&dest, Some(file_name)) {
            Err(e) if attempt == 0 && heal_if_corrupt(app_data_dir, &dest, &e) => {}
            other => return other?.ok_or_else(|| err_unavail("3D runtime file missing.", false)),
        }
    }
    Err(err_unavail("3D runtime file missing.", false))
}

#[cfg(test)]
#[path = "motion3d_component_tests.rs"]
mod tests;

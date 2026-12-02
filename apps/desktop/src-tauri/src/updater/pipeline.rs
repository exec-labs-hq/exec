//! Background install pipeline and Tauri shell commands for in-app updates.

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Manager, Runtime};

use crate::daemon_supervisor::DaemonSupervisor;
use crate::reliability::ServiceError;
use crate::ui_webview::{is_console, CallerWebview};

use super::bundle_swap::{
    extract_and_verify_bundle, relaunch_and_exit, strip_quarantine, swap_bundle_with_rollback,
};
use super::installability::{block_message, detect_installability};
use super::installer::{
    build_http_client, download_and_verify_archive, InstallCancel, InstallStepError, StagingGuard,
};
use super::manifest::{
    allow_loopback_feed, current_platform_key, resolve_feed_config, VerifiedUpdate,
};
use super::{
    emit, rec_install, AppUpdateFailure, AppUpdatePhase, AppUpdateSnapshot, UpdateCoordinator,
};

const MSG_DL: &str =
    "Exec could not download the update. Check your internet connection and try again.";
const MSG_VF: &str = "The downloaded update could not be verified. Try checking for updates again.";
const MSG_SW: &str =
    "Exec could not replace the app in its current folder. Check folder permissions and try again.";

fn guard_console<R: Runtime>(webview: &CallerWebview<R>) -> Result<(), ServiceError> {
    is_console(webview).then_some(()).ok_or_else(|| {
        tracing::warn!(target: "updater", "update command refused outside Exec Console");
        ServiceError::new("forbidden", "Open this action from Exec Console.", false)
    })
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn app_update_status<R: Runtime>(
    webview: CallerWebview<R>,
    coordinator: tauri::State<'_, Arc<UpdateCoordinator>>,
) -> Result<AppUpdateSnapshot, ServiceError> {
    guard_console(&webview)?;
    Ok(coordinator.status_snapshot())
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn app_update_check<R: Runtime>(
    webview: CallerWebview<R>,
    app: AppHandle<R>,
    coordinator: tauri::State<'_, Arc<UpdateCoordinator>>,
) -> Result<AppUpdateSnapshot, ServiceError> {
    guard_console(&webview)?;
    let feed = resolve_feed_config(crate::oss::is_oss_mode());
    Ok(coordinator
        .run_check(
            Some(&app),
            feed,
            current_platform_key(),
            allow_loopback_feed(),
        )
        .await)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn app_update_install(
    webview: CallerWebview<tauri::Wry>,
    app: AppHandle,
    coordinator: tauri::State<'_, Arc<UpdateCoordinator>>,
) -> Result<AppUpdateSnapshot, ServiceError> {
    guard_console(&webview)?;
    let i = detect_installability();
    let (snap, epoch, v, bundle, cancel) = {
        let mut g = coordinator.lock();
        g.snap.can_install_in_place = i.can_install_in_place;
        g.snap.install_block_reason = i.block_reason;
        if g.busy() {
            return Ok(g.snap.clone());
        }
        let (true, Some(bundle)) = (i.can_install_in_place, i.bundle_path) else {
            rec_install("blocked_location");
            tracing::warn!(target: "updater", reason = ?i.block_reason, "install blocked");
            return Err(ServiceError::new(
                "blocked_location",
                block_message(i.block_reason),
                false,
            ));
        };
        let v = g.verified.clone().ok_or_else(|| {
            ServiceError::new(
                "invalid_state",
                "Check for updates before installing.",
                false,
            )
        })?;
        g.epoch = g.epoch.wrapping_add(1);
        let cancel = Arc::new(InstallCancel::default());
        g.snap.phase = AppUpdatePhase::Downloading;
        g.snap.downloaded_bytes = 0;
        g.snap.total_bytes = Some(v.size);
        g.snap.failure = None;
        g.cancel = Some(cancel.clone());
        (g.snap.clone(), g.epoch, v, bundle, cancel)
    };
    emit(Some(&app), &snap);
    tauri::async_runtime::spawn(run_install(
        coordinator.inner().clone(),
        app,
        epoch,
        v,
        bundle,
        cancel,
    ));
    Ok(snap)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn app_update_cancel<R: Runtime>(
    webview: CallerWebview<R>,
    app: AppHandle<R>,
    coordinator: tauri::State<'_, Arc<UpdateCoordinator>>,
) -> Result<AppUpdateSnapshot, ServiceError> {
    guard_console(&webview)?;
    let snap = {
        let mut g = coordinator.lock();
        match g.snap.phase {
            AppUpdatePhase::Installing | AppUpdatePhase::Restarting => {
                return Err(ServiceError::new(
                    "conflict",
                    "Exec is finishing the update and cannot cancel right now.",
                    false,
                ));
            }
            AppUpdatePhase::Downloading | AppUpdatePhase::Verifying => {
                if let Some(c) = g.cancel.take() {
                    c.cancel();
                }
                g.epoch = g.epoch.wrapping_add(1);
                g.snap.phase = AppUpdatePhase::Available;
                g.snap.downloaded_bytes = 0;
                g.snap.failure = None;
                rec_install("cancelled");
                g.snap.clone()
            }
            _ => return Ok(g.snap.clone()),
        }
    };
    emit(Some(&app), &snap);
    Ok(snap)
}

async fn run_install(
    c: Arc<UpdateCoordinator>,
    app: AppHandle,
    ep: u64,
    v: VerifiedUpdate,
    target: PathBuf,
    cancel: Arc<InstallCancel>,
) {
    let Some(parent) = target.parent().map(PathBuf::from) else {
        return fail(&c, &app, ep, "swap_failed", MSG_SW);
    };
    let (Ok(stg), Ok(http)) = (
        StagingGuard::create_in(&parent),
        build_http_client(allow_loopback_feed()),
    ) else {
        return fail(&c, &app, ep, "download_failed", MSG_DL);
    };
    let zip = stg.0.join("archive.zip");
    if let Err(e) =
        download_and_verify_archive(&http, &v.url, v.size, &v.sha256, &zip, &cancel, |b| {
            progress(&c, &app, ep, b)
        })
        .await
    {
        return step_err(&c, &app, ep, e);
    }
    if !phase(&c, &app, ep, &cancel, AppUpdatePhase::Verifying) {
        return;
    }
    let staged = match extract_and_verify_bundle(&zip, &stg.0, &target, &cancel).await {
        Ok(p) => p,
        Err(e) => return step_err(&c, &app, ep, e),
    };
    if !phase(&c, &app, ep, &cancel, AppUpdatePhase::Installing) {
        return;
    }
    strip_quarantine(&staged).await;
    let (a2, t2) = (app.clone(), target.clone());
    let swapped = tauri::async_runtime::spawn_blocking(move || {
        if let Some(sup) = a2.try_state::<Arc<DaemonSupervisor>>() {
            sup.shutdown();
        }
        swap_bundle_with_rollback(&t2, &staged)
    })
    .await;
    drop(stg);
    if !matches!(swapped, Ok(Ok(()))) {
        if let Some(sup) = app.try_state::<Arc<DaemonSupervisor>>() {
            sup.start_in_background();
        }
        return fail(&c, &app, ep, "swap_failed", MSG_SW);
    }
    let s = {
        let mut g = c.lock();
        g.snap.phase = AppUpdatePhase::Restarting;
        g.cancel = None;
        g.snap.clone()
    };
    rec_install("restarting");
    emit(Some(&app), &s);
    let a3 = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || relaunch_and_exit(&a3, &target)).await;
}

fn progress(c: &UpdateCoordinator, app: &AppHandle, ep: u64, b: u64) {
    let mut g = c.lock();
    if g.epoch == ep && g.snap.phase == AppUpdatePhase::Downloading {
        g.snap.downloaded_bytes = b;
        let s = g.snap.clone();
        drop(g);
        emit(Some(app), &s);
    }
}

fn phase(
    c: &UpdateCoordinator,
    app: &AppHandle,
    ep: u64,
    cancel: &InstallCancel,
    next: AppUpdatePhase,
) -> bool {
    let mut g = c.lock();
    if g.epoch != ep || cancel.is_cancelled() {
        return false;
    }
    g.snap.phase = next;
    if next == AppUpdatePhase::Installing {
        g.cancel = None;
    }
    let s = g.snap.clone();
    drop(g);
    emit(Some(app), &s);
    true
}

fn step_err(c: &UpdateCoordinator, app: &AppHandle, ep: u64, e: InstallStepError) {
    match e {
        InstallStepError::Cancelled => {}
        InstallStepError::DownloadFailed(code) => {
            tracing::warn!(target: "updater", code, "download failed");
            fail(c, app, ep, "download_failed", MSG_DL);
        }
        InstallStepError::VerificationFailed(code) => {
            tracing::warn!(target: "updater", code, "verify failed");
            fail(c, app, ep, "verification_failed", MSG_VF);
        }
    }
}

fn fail(c: &UpdateCoordinator, app: &AppHandle, ep: u64, out: &'static str, msg: &'static str) {
    let mut g = c.lock();
    if g.epoch != ep {
        return;
    }
    g.snap.phase = AppUpdatePhase::Available;
    g.snap.downloaded_bytes = 0;
    g.cancel = None;
    g.snap.failure = Some(AppUpdateFailure {
        message: msg.into(),
        retryable: true,
    });
    let s = g.snap.clone();
    drop(g);
    rec_install(out);
    emit(Some(app), &s);
}

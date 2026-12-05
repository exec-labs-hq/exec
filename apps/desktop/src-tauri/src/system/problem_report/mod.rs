//! Saves a redacted diagnostics zip and returns a version-only GitHub issue link.

mod save;

use std::io;
use std::path::PathBuf;
use std::sync::Arc;

use exec_domain::diagnostics_bundle::{build_report, issue_url, BuildInfo, Flags, Sources};
use exec_fatal_record::FatalRecorder;
use serde::Serialize;
use tauri::{AppHandle, Manager};
use tokio::sync::Semaphore;

use crate::reliability::ServiceError;
use crate::ui_webview::{is_console, CallerWebview};

static EXPORT_PERMIT: Semaphore = Semaphore::const_new(1);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsExport {
    pub file_name: String,
    pub issue_url: String,
}

struct Inputs {
    downloads: PathBuf,
    build: BuildInfo,
    flags: Flags,
    sources: Sources,
}

#[tauri::command]
pub async fn diagnostics_export<R: tauri::Runtime>(
    app: AppHandle<R>,
    webview: CallerWebview<R>,
) -> Result<DiagnosticsExport, ServiceError> {
    let result = if !is_console(&webview) {
        Err(ServiceError::new(
            "forbidden",
            "Reporting a problem is only available in Exec Console.",
            false,
        ))
    } else if let Ok(permit) = EXPORT_PERMIT.try_acquire() {
        tauri::async_runtime::spawn_blocking(move || {
            // The worker retains the permit even if the renderer times out or goes away.
            let _permit = permit;
            export(&gather(&app)?)
        })
        .await
        .unwrap_or_else(|_| Err(prepare_failed()))
    } else {
        Err(ServiceError::new(
            "busy",
            "A report is already being prepared.",
            true,
        ))
    };
    finish(result)
}

fn finish(
    result: Result<DiagnosticsExport, ServiceError>,
) -> Result<DiagnosticsExport, ServiceError> {
    let outcome = match &result {
        Ok(_) => {
            tracing::info!(target: "diagnostics", "diagnostics exported");
            "exported"
        }
        Err(error) => {
            tracing::warn!(target: "diagnostics", code = %error.code, "diagnostics export did not complete");
            match error.code.as_str() {
                "forbidden" => "refused",
                "busy" => "busy",
                "downloads_unavailable" => "downloads_unavailable",
                _ => "failed",
            }
        }
    };
    exec_runtime_metrics::inc(
        exec_runtime_metrics::APP_DIAGNOSTICS_EXPORTS_TOTAL,
        &[("outcome", outcome)],
    );
    result
}

fn prepare_failed() -> ServiceError {
    ServiceError::new("prepare_failed", "Exec could not prepare the report.", true)
}

fn downloads_unavailable() -> ServiceError {
    ServiceError::new(
        "downloads_unavailable",
        "Exec could not find your Downloads folder.",
        true,
    )
}

fn save_error(error: io::Error) -> ServiceError {
    match error.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => downloads_unavailable(),
        _ => ServiceError::new(
            "save_failed",
            "Exec could not save the diagnostics file.",
            true,
        ),
    }
}

#[cfg(target_os = "macos")]
fn os_version() -> String {
    let version = objc2_foundation::NSProcessInfo::processInfo().operatingSystemVersion();
    format!(
        "{}.{}.{}",
        version.majorVersion, version.minorVersion, version.patchVersion
    )
}

#[cfg(not(target_os = "macos"))]
fn os_version() -> String {
    crate::platform_os_version()
}

fn gather<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<Inputs, ServiceError> {
    let downloads = app
        .path()
        .download_dir()
        .map_err(|_| downloads_unavailable())?;
    let recorder = app.try_state::<Arc<FatalRecorder>>();
    let channel = recorder
        .as_ref()
        .map_or("unknown", |r| r.build_channel())
        .to_owned();
    let diagnostics_root = recorder
        .as_ref()
        .and_then(|r| r.event_directory())
        .and_then(|events| events.parent().map(PathBuf::from));
    let home = std::env::var_os("HOME").map(PathBuf::from);
    Ok(Inputs {
        downloads,
        build: BuildInfo {
            app_version: env!("CARGO_PKG_VERSION").into(),
            commit_sha: option_env!("EXEC_BUILD_COMMIT").unwrap_or("unknown").into(),
            channel,
            os: std::env::consts::OS.into(),
            os_version: os_version(),
            arch: std::env::consts::ARCH.into(),
        },
        flags: Flags {
            oss_mode: crate::oss::is_oss_mode(),
            usage_data_enabled: crate::metrics::State::consent_state().enabled,
        },
        sources: Sources {
            log_dir: exec_runtime_logging::default_directory(),
            diagnostics_root,
            reports_dir: cfg!(target_os = "macos")
                .then(|| home.map(|h| h.join("Library/Logs/DiagnosticReports")))
                .flatten(),
        },
    })
}

fn export(inputs: &Inputs) -> Result<DiagnosticsExport, ServiceError> {
    let now = chrono::Utc::now();
    let report = build_report(
        &inputs.build,
        inputs.flags,
        &inputs.sources,
        std::env::vars_os(),
        now,
    )
    .map_err(|_| prepare_failed())?;
    let saved = save::write_unique(&inputs.downloads, now, &report.zip).map_err(save_error)?;
    if tauri_plugin_opener::reveal_item_in_dir(&saved.path).is_err() {
        tracing::warn!(target: "diagnostics", code = "reveal_failed", "could not reveal diagnostics file");
    }
    Ok(DiagnosticsExport {
        file_name: saved.file_name,
        issue_url: issue_url(&inputs.build),
    })
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;

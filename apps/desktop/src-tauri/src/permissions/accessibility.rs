//! Native Accessibility trust, consent, and recovery for the running app.

use crate::reliability::ServiceError;
use crate::ui_webview::{is_console, CallerWebview};

#[cfg(target_os = "macos")]
use core_foundation::{
    base::{Boolean, TCFType},
    boolean::CFBoolean,
    bundle::CFBundle,
    dictionary::{CFDictionary, CFDictionaryRef},
    string::{CFString, CFStringRef},
};

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    static kAXTrustedCheckOptionPrompt: CFStringRef;
    fn AXIsProcessTrusted() -> Boolean;
    fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> Boolean;
}

/// Read Accessibility trust without prompting.
#[cfg(target_os = "macos")]
pub(crate) fn is_accessibility_trusted() -> bool {
    // SAFETY: `AXIsProcessTrusted` is a pure current-process trust read with no
    // options dictionary. Passing a non-null empty CFDictionary to
    // `AXIsProcessTrustedWithOptions` causes HIServices to look up
    // `kAXTrustedCheckOptionPrompt`, receive NULL, and pass NULL to
    // `CFGetTypeID` when the responsible process is not yet trusted.
    unsafe { AXIsProcessTrusted() != 0 }
}

/// Ask macOS to register or show the Accessibility setup prompt.
#[cfg(target_os = "macos")]
pub(super) fn request_accessibility() {
    // SAFETY: The documented API copies the small Core Foundation dictionary
    // before it returns. The option only permits this explicit call to ask
    // macOS to show its own prompt.
    unsafe {
        let key = CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt);
        let value = CFBoolean::true_value();
        let options = CFDictionary::from_CFType_pairs(&[(key.as_CFType(), value.as_CFType())]);
        let _ = AXIsProcessTrustedWithOptions(options.as_concrete_TypeRef());
    }
}

enum RecoveryAttempt {
    Refused(ServiceError),
    Attempted(Result<(), ServiceError>),
}

fn finish_recovery(
    started: std::time::Instant,
    attempt: RecoveryAttempt,
) -> Result<(), ServiceError> {
    let (result, outcome) = match attempt {
        RecoveryAttempt::Refused(error) => {
            tracing::warn!(
                target: "permissions",
                code = %error.code,
                "Accessibility recovery refused outside Exec Console"
            );
            (Err(error), "refused")
        }
        RecoveryAttempt::Attempted(Ok(())) => (Ok(()), "requested"),
        RecoveryAttempt::Attempted(Err(error)) => {
            tracing::warn!(
                target: "permissions",
                code = %error.code,
                "could not reveal the running app"
            );
            (Err(error), "failed")
        }
    };
    tracing::debug!(
        target: "permissions",
        outcome,
        duration_ms = started.elapsed().as_millis() as u64,
        "Accessibility recovery handoff finished"
    );
    exec_runtime_metrics::inc(
        exec_runtime_metrics::APP_ACCESSIBILITY_RECOVERY_TOTAL,
        &[("outcome", outcome)],
    );
    result
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn reveal_accessibility_app<R: tauri::Runtime>(
    webview: CallerWebview<R>,
) -> Result<(), ServiceError> {
    let started = std::time::Instant::now();
    if !is_console(&webview) {
        return finish_recovery(
            started,
            RecoveryAttempt::Refused(ServiceError::new(
                "forbidden",
                "Open this action from Exec Console.",
                false,
            )),
        );
    }
    let result = tauri::async_runtime::spawn_blocking(reveal_running_bundle)
        .await
        .unwrap_or_else(|_| Err(ServiceError::internal()));
    finish_recovery(started, RecoveryAttempt::Attempted(result))
}

#[cfg(any(target_os = "macos", test))]
fn reveal_bundle_path(
    bundle_path: Option<std::path::PathBuf>,
    opener: impl FnOnce(std::path::PathBuf) -> Result<(), ServiceError>,
) -> Result<(), ServiceError> {
    let Some(app) = bundle_path.filter(|path| {
        path.extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("app"))
    }) else {
        return Err(ServiceError::new(
            "unavailable",
            "Exec is not running from an app bundle.",
            false,
        ));
    };
    opener(app)
}

#[cfg(target_os = "macos")]
fn reveal_running_bundle() -> Result<(), ServiceError> {
    // The main bundle comes from the process. A lookup by bundle identifier can
    // pick a different copy of Exec, which is the ambiguity this action resolves.
    reveal_bundle_path(CFBundle::main_bundle().path(), |app| {
        tauri_plugin_opener::reveal_item_in_dir(app).map_err(|_| {
            ServiceError::new("unavailable", "Exec could not be shown in Finder.", true)
        })
    })
}

#[cfg(not(target_os = "macos"))]
fn reveal_running_bundle() -> Result<(), ServiceError> {
    Err(ServiceError::new(
        "unavailable",
        "This action is available only on macOS.",
        false,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::Instant;
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime};
    use tauri::{LogicalPosition, LogicalSize, Webview, WebviewBuilder, WebviewWindowBuilder};

    struct WebviewRef<'a>(&'a Webview<MockRuntime>);
    impl AsRef<Webview<MockRuntime>> for WebviewRef<'_> {
        fn as_ref(&self) -> &Webview<MockRuntime> {
            self.0
        }
    }

    fn sample_count(batch: &exec_runtime_metrics::Batch, expected_outcome: &str) -> f64 {
        batch
            .samples
            .iter()
            .filter(|sample| {
                sample.name == exec_runtime_metrics::APP_ACCESSIBILITY_RECOVERY_TOTAL
                    && sample.labels.get("outcome").map(String::as_str) == Some(expected_outcome)
            })
            .map(|sample| sample.value)
            .sum()
    }

    #[test]
    fn recovery_records_refused_failed_and_ok_metrics_and_logs_without_sensitive_paths() {
        let _turn = crate::metrics::global_test_lock();
        exec_runtime_metrics::set_enabled(true);
        let _ = exec_runtime_metrics::drain();

        let secret_bundle = PathBuf::from("/Users/secret-person/PrivateFolder/Exec.app");
        let lines = exec_runtime_logging::capture_json_lines("test", || {
            let refused = finish_recovery(
                Instant::now(),
                RecoveryAttempt::Refused(ServiceError::new(
                    "forbidden",
                    "Open this action from Exec Console.",
                    false,
                )),
            );
            assert_eq!(refused.unwrap_err().code, "forbidden");

            let failed = finish_recovery(
                Instant::now(),
                RecoveryAttempt::Attempted(reveal_bundle_path(
                    Some(secret_bundle.clone()),
                    |_path| {
                        Err(ServiceError::new(
                            "unavailable",
                            "Exec could not be shown in Finder.",
                            true,
                        ))
                    },
                )),
            );
            assert_eq!(failed.unwrap_err().code, "unavailable");

            let ok = finish_recovery(
                Instant::now(),
                RecoveryAttempt::Attempted(reveal_bundle_path(Some(secret_bundle), |_path| Ok(()))),
            );
            assert!(ok.is_ok());
        });

        let batch = exec_runtime_metrics::drain().expect("accessibility recovery metrics recorded");
        exec_runtime_metrics::set_enabled(false);

        assert_eq!(sample_count(&batch, "refused"), 1.0);
        assert_eq!(sample_count(&batch, "failed"), 1.0);
        assert_eq!(sample_count(&batch, "requested"), 1.0);

        assert!(lines.iter().any(|line| {
            line["level"] == "WARN"
                && line["component"] == "permissions"
                && line["code"] == "forbidden"
                && line["msg"] == "Accessibility recovery refused outside Exec Console"
        }));
        assert!(lines.iter().any(|line| {
            line["level"] == "WARN"
                && line["component"] == "permissions"
                && line["code"] == "unavailable"
                && line["msg"] == "could not reveal the running app"
        }));
        assert!(lines.iter().any(|line| {
            line["level"] == "DEBUG"
                && line["component"] == "permissions"
                && line["outcome"] == "requested"
        }));
        let serialized_logs = serde_json::to_string(&lines).unwrap();
        assert!(!serialized_logs.contains("secret-person"));
        assert!(!serialized_logs.contains("PrivateFolder"));
        assert!(!serialized_logs.contains("Exec.app"));
    }

    #[test]
    fn reveal_command_records_refused_for_non_console_and_child_webviews() {
        let _turn = crate::metrics::global_test_lock();
        exec_runtime_metrics::set_enabled(true);
        let _ = exec_runtime_metrics::drain();

        let app = mock_builder()
            .invoke_handler(tauri::generate_handler![reveal_accessibility_app])
            .build(mock_context(noop_assets()))
            .unwrap();
        let _console = WebviewWindowBuilder::new(&app, "console", Default::default())
            .build()
            .unwrap();
        let auth = WebviewWindowBuilder::new(&app, "auth", Default::default())
            .build()
            .unwrap();
        let child = tauri::Manager::get_window(&app, "console")
            .unwrap()
            .add_child(
                WebviewBuilder::new("browser-child", Default::default()),
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(80.0, 80.0),
            )
            .unwrap();

        let make_req = || tauri::webview::InvokeRequest {
            cmd: "reveal_accessibility_app".into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: Default::default(),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.to_owned(),
        };
        assert_eq!(
            get_ipc_response(&auth, make_req()).unwrap_err()["code"],
            "forbidden"
        );
        assert_eq!(
            get_ipc_response(&WebviewRef(&child), make_req()).unwrap_err()["code"],
            "forbidden"
        );

        let batch = exec_runtime_metrics::drain().expect("refusal samples recorded");
        exec_runtime_metrics::set_enabled(false);
        assert_eq!(sample_count(&batch, "refused"), 2.0);
        assert_eq!(sample_count(&batch, "failed"), 0.0);
    }
}

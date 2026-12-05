use chrono::TimeZone;

use super::save::write_unique;
use super::*;

fn at() -> chrono::DateTime<chrono::Utc> {
    chrono::Utc.with_ymd_and_hms(2026, 12, 5, 9, 12, 3).unwrap()
}

#[test]
fn saves_with_a_sortable_name() {
    let dir = tempfile::tempdir().unwrap();
    let saved = write_unique(dir.path(), at(), b"zip").unwrap();
    assert_eq!(saved.file_name, "Exec-diagnostics-20261205-091203.zip");
    assert_eq!(std::fs::read(saved.path).unwrap(), b"zip");
}

#[test]
fn never_overwrites_an_existing_file() {
    let dir = tempfile::tempdir().unwrap();
    let first = write_unique(dir.path(), at(), b"one").unwrap();
    let second = write_unique(dir.path(), at(), b"two").unwrap();
    assert_eq!(second.file_name, "Exec-diagnostics-20261205-091203-1.zip");
    assert_eq!(std::fs::read(first.path).unwrap(), b"one");
}

#[test]
fn missing_downloads_is_reported_without_creating_it() {
    let dir = tempfile::tempdir().unwrap();
    let nested = dir.path().join("Downloads");
    assert_eq!(
        write_unique(&nested, at(), b"x").unwrap_err().kind(),
        std::io::ErrorKind::NotFound
    );
    assert!(!nested.exists());
}

#[cfg(unix)]
#[test]
fn saved_archive_is_owner_only() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let saved = write_unique(dir.path(), at(), b"zip").unwrap();
    let mode = std::fs::metadata(saved.path).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600);
}

struct WebviewRef<'a>(&'a tauri::Webview<tauri::test::MockRuntime>);

impl AsRef<tauri::Webview<tauri::test::MockRuntime>> for WebviewRef<'_> {
    fn as_ref(&self) -> &tauri::Webview<tauri::test::MockRuntime> {
        self.0
    }
}

fn export_request() -> tauri::webview::InvokeRequest {
    tauri::webview::InvokeRequest {
        cmd: "diagnostics_export".into(),
        callback: tauri::ipc::CallbackFn(0),
        error: tauri::ipc::CallbackFn(1),
        url: "tauri://localhost".parse().unwrap(),
        body: Default::default(),
        headers: Default::default(),
        invoke_key: tauri::test::INVOKE_KEY.to_owned(),
    }
}

#[test]
fn non_console_windows_and_child_webviews_are_refused_and_counted() {
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets};
    use tauri::{LogicalPosition, LogicalSize, WebviewBuilder, WebviewWindowBuilder};

    let _turn = crate::metrics::global_test_lock();
    exec_runtime_metrics::set_enabled(true);
    let _ = exec_runtime_metrics::drain();

    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![diagnostics_export])
        .build(mock_context(noop_assets()))
        .unwrap();
    let _console = WebviewWindowBuilder::new(&app, "console", Default::default())
        .build()
        .unwrap();
    let auth = WebviewWindowBuilder::new(&app, "auth", Default::default())
        .build()
        .unwrap();
    let child = app
        .get_window("console")
        .unwrap()
        .add_child(
            WebviewBuilder::new("browser-child", Default::default()),
            LogicalPosition::new(0.0, 0.0),
            LogicalSize::new(80.0, 80.0),
        )
        .unwrap();
    let auth_error = get_ipc_response(&auth, export_request()).unwrap_err();
    let child_error = get_ipc_response(&WebviewRef(&child), export_request()).unwrap_err();
    let batch = exec_runtime_metrics::drain();
    exec_runtime_metrics::set_enabled(false);

    assert_eq!(auth_error["code"], "forbidden");
    assert_eq!(child_error["code"], "forbidden");
    let refused: f64 = batch
        .into_iter()
        .flat_map(|batch| batch.samples)
        .filter(|sample| {
            sample.name == exec_runtime_metrics::APP_DIAGNOSTICS_EXPORTS_TOTAL
                && sample
                    .labels
                    .get("outcome")
                    .is_some_and(|value| value == "refused")
        })
        .map(|sample| sample.value)
        .sum();
    assert_eq!(refused, 2.0);
}

#[test]
fn console_export_is_busy_until_the_worker_releases_its_permit() {
    use std::sync::mpsc::sync_channel;
    use std::time::Duration;
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets};
    use tauri::WebviewWindowBuilder;

    let _turn = crate::metrics::global_test_lock();
    exec_runtime_metrics::set_enabled(true);
    let _ = exec_runtime_metrics::drain();
    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![diagnostics_export])
        .build(mock_context(noop_assets()))
        .unwrap();
    let console = WebviewWindowBuilder::new(&app, "console", Default::default())
        .build()
        .unwrap();
    let (ready, started) = sync_channel(1);
    let (release, released) = sync_channel(1);
    let worker = tauri::async_runtime::spawn_blocking(move || {
        let _permit = EXPORT_PERMIT.try_acquire().unwrap();
        ready.send(()).unwrap();
        released.recv_timeout(Duration::from_secs(5)).unwrap();
    });
    started.recv_timeout(Duration::from_secs(5)).unwrap();

    let result = get_ipc_response(&console, export_request());
    release.send(()).unwrap();
    tauri::async_runtime::block_on(worker).unwrap();
    let batch = exec_runtime_metrics::drain().expect("busy outcome recorded");
    exec_runtime_metrics::set_enabled(false);

    assert_eq!(result.unwrap_err()["code"], "busy");
    assert!(EXPORT_PERMIT.try_acquire().is_ok());
    assert!(batch.samples.iter().any(|sample| {
        sample.name == exec_runtime_metrics::APP_DIAGNOSTICS_EXPORTS_TOTAL
            && sample
                .labels
                .get("outcome")
                .is_some_and(|value| value == "busy")
    }));
}

#[test]
fn missing_downloads_is_a_distinct_failure_metric() {
    let _turn = crate::metrics::global_test_lock();
    exec_runtime_metrics::set_enabled(true);
    let _ = exec_runtime_metrics::drain();
    let dir = tempfile::tempdir().unwrap();
    let missing = dir.path().join("Downloads");
    let error = write_unique(&missing, at(), b"zip").unwrap_err();
    let result = finish(Err(save_error(error)));
    let batch = exec_runtime_metrics::drain().expect("missing Downloads outcome recorded");
    exec_runtime_metrics::set_enabled(false);

    assert_eq!(result.unwrap_err().code, "downloads_unavailable");
    assert!(batch.samples.iter().any(|sample| {
        sample.name == exec_runtime_metrics::APP_DIAGNOSTICS_EXPORTS_TOTAL
            && sample
                .labels
                .get("outcome")
                .is_some_and(|value| value == "downloads_unavailable")
    }));
}

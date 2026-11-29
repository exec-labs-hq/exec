use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime};
use tauri::{
    LogicalPosition, LogicalSize, Manager, Webview, WebviewBuilder, WebviewWindow,
    WebviewWindowBuilder,
};

use super::*;

fn event(json: &str) -> MetricRecord {
    serde_json::from_str(json).unwrap()
}

struct IpcFixture {
    _app: tauri::App<MockRuntime>,
    console: WebviewWindow<MockRuntime>,
    auth: WebviewWindow<MockRuntime>,
    browser: Webview<MockRuntime>,
    artifact: Webview<MockRuntime>,
}

fn ipc_fixture() -> IpcFixture {
    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![
            metric_record,
            metrics_enabled,
            set_metrics_enabled
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    let console = WebviewWindowBuilder::new(&app, "console", Default::default())
        .build()
        .unwrap();
    let auth = WebviewWindowBuilder::new(&app, "auth", Default::default())
        .build()
        .unwrap();
    let host_win = app.get_window("console").unwrap();
    let browser = host_win
        .add_child(
            WebviewBuilder::new("browser-tab-1", Default::default()),
            LogicalPosition::new(0.0, 0.0),
            LogicalSize::new(100.0, 100.0),
        )
        .unwrap();
    let artifact = host_win
        .add_child(
            WebviewBuilder::new("artifact-page-1", Default::default()),
            LogicalPosition::new(0.0, 0.0),
            LogicalSize::new(100.0, 100.0),
        )
        .unwrap();
    IpcFixture {
        _app: app,
        console,
        auth,
        browser,
        artifact,
    }
}

fn invoke_window(
    window: &WebviewWindow<MockRuntime>,
    cmd: &str,
    body: serde_json::Value,
) -> Result<tauri::ipc::InvokeResponseBody, serde_json::Value> {
    get_ipc_response(
        window,
        tauri::webview::InvokeRequest {
            cmd: cmd.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: tauri::ipc::InvokeBody::Json(body),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.to_owned(),
        },
    )
}

#[test]
fn unknown_fields_are_refused_by_the_command_shape() {
    assert!(serde_json::from_str::<MetricRecord>(r#"{"name":"x","user":"alice"}"#).is_err());
}

#[test]
fn oversized_records_never_reach_the_registry() {
    let _turn = crate::metrics::global_test_lock();
    exec_runtime_metrics::set_enabled(true);
    let before = exec_runtime_metrics::refused_count();
    record_for_caller(
        true,
        &event(&format!(r#"{{"name":"{}"}}"#, "x".repeat(MAX_TEXT + 1))),
    );
    let many: String = (0..=MAX_LABELS)
        .map(|i| format!(r#""l{i}":"v""#))
        .collect::<Vec<_>>()
        .join(",");
    record_for_caller(
        true,
        &event(&format!(
            r#"{{"name":"exec_ui_error_toasts_total","labels":{{{many}}}}}"#
        )),
    );
    assert_eq!(exec_runtime_metrics::refused_count(), before);
    exec_runtime_metrics::set_enabled(false);
}

#[test]
fn a_catalog_violation_from_the_webview_is_refused_and_counted() {
    let _turn = crate::metrics::global_test_lock();
    exec_runtime_metrics::set_enabled(true);
    let before = exec_runtime_metrics::refused_count();
    record_for_caller(
        true,
        &event(r#"{"name":"exec_ui_feature_used_total","labels":{"feature":"made_up"}}"#),
    );
    assert!(exec_runtime_metrics::refused_count() > before);
    exec_runtime_metrics::set_enabled(false);
}

#[test]
fn pure_decisions_enforce_primary_webview_and_renderer_metric_allowlist() {
    let valid_ui = event(r#"{"name":"exec_ui_error_toasts_total"}"#);
    let onboarding = event(
        r#"{"name":"exec_ui_onboarding_ended_total","labels":{"outcome":"finished","step":"ready"}}"#,
    );
    let native_only = event(r#"{"name":"exec_app_launches_total"}"#);
    assert!(should_record(true, &valid_ui));
    assert!(!should_record(false, &valid_ui));
    assert!(should_record(true, &onboarding));
    assert!(!should_record(false, &onboarding));
    assert!(!should_record(true, &native_only));
    assert!(!should_record(false, &native_only));
}

#[test]
fn metric_record_accepts_only_primary_webviews_and_renderer_metrics() {
    let _turn = crate::metrics::global_test_lock();
    let fixture = ipc_fixture();
    exec_runtime_metrics::set_enabled(true);
    let _ = exec_runtime_metrics::drain();

    // Non-renderer metric from console is rejected.
    invoke_window(
        &fixture.console,
        "metric_record",
        serde_json::json!({ "event": { "name": "exec_app_launches_total" } }),
    )
    .unwrap();
    // Child webviews (`browser-*`, `artifact-page-*`) are rejected even for renderer metrics.
    for child in [&fixture.browser, &fixture.artifact] {
        metric_record(
            child.clone(),
            event(r#"{"name":"exec_ui_error_toasts_total"}"#),
        );
        metric_record(
            child.clone(),
            event(
                r#"{"name":"exec_ui_onboarding_ended_total","labels":{"outcome":"finished","step":"ready"}}"#,
            ),
        );
    }
    assert!(
        exec_runtime_metrics::drain().is_none(),
        "non-renderer metrics and child webviews must never record"
    );

    // Primary webviews (`console` and `auth`) may record the 4 renderer metrics.
    let refused_before = exec_runtime_metrics::refused_count();
    invoke_window(
        &fixture.console,
        "metric_record",
        serde_json::json!({
            "event": {
                "name": exec_runtime_metrics::UI_FEATURE_USED_TOTAL,
                "labels": { "feature": "settings" }
            }
        }),
    )
    .unwrap();
    invoke_window(
        &fixture.auth,
        "metric_record",
        serde_json::json!({ "event": { "name": exec_runtime_metrics::UI_ERROR_TOASTS_TOTAL } }),
    )
    .unwrap();
    invoke_window(
        &fixture.console,
        "metric_record",
        serde_json::json!({ "event": { "name": exec_runtime_metrics::APP_IPC_TIMEOUTS_TOTAL } }),
    )
    .unwrap();
    invoke_window(
        &fixture.console,
        "metric_record",
        serde_json::json!({
            "event": {
                "name": exec_runtime_metrics::UI_ONBOARDING_ENDED_TOTAL,
                "labels": { "outcome": "finished", "step": "ready" }
            }
        }),
    )
    .unwrap();

    let batch = exec_runtime_metrics::drain();
    let refused_after = exec_runtime_metrics::refused_count();
    exec_runtime_metrics::set_enabled(false);

    assert_eq!(refused_after, refused_before);
    let batch = batch.expect("renderer metrics recorded");
    assert!(
        batch.samples.contains(&exec_runtime_metrics::Sample {
            name: exec_runtime_metrics::UI_ONBOARDING_ENDED_TOTAL.to_owned(),
            labels: BTreeMap::from([
                ("outcome".to_owned(), "finished".to_owned()),
                ("step".to_owned(), "ready".to_owned()),
            ]),
            value: 1.0,
            buckets: Vec::new(),
            sum: 0.0,
        }),
        "expected exec_ui_onboarding_ended_total{{outcome=\"finished\",step=\"ready\"}} in drained batch: {:?}",
        batch.samples
    );
    assert_eq!(batch.samples.len(), 4);
}

#[test]
fn settings_commands_allow_only_console_and_reject_auth_and_child_webviews_with_structured_warn() {
    let IpcFixture {
        _app,
        console,
        auth,
        browser,
        artifact,
    } = ipc_fixture();
    let _turn = crate::metrics::global_test_lock();
    exec_runtime_metrics::set_enabled(false);

    let ok = invoke_window(&console, "metrics_enabled", serde_json::json!({}))
        .unwrap()
        .deserialize::<MetricsConsentState>()
        .unwrap();
    assert_eq!(ok.enabled, exec_runtime_metrics::is_enabled());

    // Reject `auth` primary window over IPC.
    let auth_lines = exec_runtime_logging::capture_json_lines("app", || {
        let read_err = invoke_window(&auth, "metrics_enabled", serde_json::json!({})).unwrap_err();
        assert_eq!(read_err["code"], "forbidden");
        assert_eq!(
            read_err["message"],
            "Settings can only be changed from Exec Console."
        );
        let write_err = invoke_window(
            &auth,
            "set_metrics_enabled",
            serde_json::json!({ "enabled": false }),
        )
        .unwrap_err();
        assert_eq!(write_err["code"], "forbidden");
    });
    assert_eq!(auth_lines.len(), 2);
    assert_eq!(auth_lines[0]["level"], "WARN");
    assert_eq!(
        auth_lines[0]["msg"],
        "metrics settings command refused for non-console webview"
    );
    assert_eq!(auth_lines[0]["command"], "metrics_enabled");
    assert_eq!(auth_lines[1]["command"], "set_metrics_enabled");

    // Reject `browser-*` and `artifact-page-*` child webviews hosted inside `console`.
    for child in [&browser, &artifact] {
        let child_lines = exec_runtime_logging::capture_json_lines("app", || {
            let err = metrics_enabled(child.clone()).unwrap_err();
            assert_eq!(err.code, "forbidden");
            let err2 = set_metrics_enabled(child.clone(), false).unwrap_err();
            assert_eq!(err2.code, "forbidden");
        });
        assert_eq!(child_lines.len(), 2);
    }
}

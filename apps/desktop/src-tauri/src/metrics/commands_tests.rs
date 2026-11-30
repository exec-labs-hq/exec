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
    let _ = exec_runtime_metrics::drain();
    let before = exec_runtime_metrics::refused_count();
    record_for_caller(
        true,
        &event(r#"{"name":"exec_ui_feature_used_total","labels":{"feature":"made_up"}}"#),
    );
    record_for_caller(
        true,
        &event(r#"{"name":"exec_ui_onboarding_screen_practice_total","labels":{"tool":"lasso"}}"#),
    );
    record_for_caller(
        true,
        &event(
            r#"{"name":"exec_ui_onboarding_screen_practice_total","labels":{"tool":"pencil","extra":"1"}}"#,
        ),
    );
    assert_eq!(exec_runtime_metrics::refused_count(), before + 3);
    assert!(exec_runtime_metrics::drain().is_none());
    exec_runtime_metrics::set_enabled(false);
}

#[test]
fn pure_decisions_enforce_primary_webview_and_renderer_metric_allowlist() {
    let valid_ui = event(r#"{"name":"exec_ui_error_toasts_total"}"#);
    let onboarding = event(
        r#"{"name":"exec_ui_onboarding_ended_total","labels":{"outcome":"finished","step":"ready"}}"#,
    );
    let screen_practice =
        event(r#"{"name":"exec_ui_onboarding_screen_practice_total","labels":{"tool":"pencil"}}"#);
    let native_only = event(r#"{"name":"exec_app_launches_total"}"#);
    assert!(should_record(true, &valid_ui));
    assert!(!should_record(false, &valid_ui));
    assert!(should_record(true, &onboarding));
    assert!(!should_record(false, &onboarding));
    assert!(should_record(true, &screen_practice));
    assert!(!should_record(false, &screen_practice));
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
    // Child webviews and disabled consent must never record renderer metrics.
    exec_runtime_metrics::set_enabled(false);
    invoke_window(
        &fixture.console,
        "metric_record",
        serde_json::json!({
            "event": { "name": exec_runtime_metrics::UI_ONBOARDING_SCREEN_PRACTICE_TOTAL, "labels": { "tool": "pencil" } }
        }),
    )
    .unwrap();
    exec_runtime_metrics::set_enabled(true);
    for child in [&fixture.browser, &fixture.artifact] {
        metric_record(
            child.clone(),
            event(r#"{"name":"exec_ui_error_toasts_total"}"#),
        );
        metric_record(
            child.clone(),
            event(
                r#"{"name":"exec_ui_onboarding_screen_practice_total","labels":{"tool":"area"}}"#,
            ),
        );
    }
    assert!(
        exec_runtime_metrics::drain().is_none(),
        "disabled consent, non-renderer metrics, and child webviews must never record"
    );

    // Primary webviews (`console` and `auth`) may record the 5 renderer metrics.
    let refused_before = exec_runtime_metrics::refused_count();
    use exec_runtime_metrics as m;
    let rec = |win: &WebviewWindow<MockRuntime>, name: &str, labels: &[(&str, &str)]| {
        let map: BTreeMap<&str, &str> = labels.iter().copied().collect();
        let ev = serde_json::json!({ "event": { "name": name, "labels": map } });
        invoke_window(win, "metric_record", ev).unwrap();
    };
    rec(
        &fixture.console,
        m::UI_FEATURE_USED_TOTAL,
        &[("feature", "settings")],
    );
    rec(&fixture.auth, m::UI_ERROR_TOASTS_TOTAL, &[]);
    rec(&fixture.console, m::APP_IPC_TIMEOUTS_TOTAL, &[]);
    rec(
        &fixture.console,
        m::UI_ONBOARDING_ENDED_TOTAL,
        &[("outcome", "finished"), ("step", "ready")],
    );
    rec(
        &fixture.console,
        m::UI_ONBOARDING_SCREEN_PRACTICE_TOTAL,
        &[("tool", "pencil")],
    );
    rec(
        &fixture.auth,
        m::UI_ONBOARDING_SCREEN_PRACTICE_TOTAL,
        &[("tool", "area")],
    );

    let batch = m::drain().expect("renderer metrics recorded");
    let refused_after = m::refused_count();
    m::set_enabled(false);
    assert_eq!(refused_after, refused_before);
    for tool in ["pencil", "area"] {
        let labels = BTreeMap::from([("tool".to_owned(), tool.to_owned())]);
        assert!(batch.samples.iter().any(|s| {
            s.name == m::UI_ONBOARDING_SCREEN_PRACTICE_TOTAL && s.labels == labels && s.value == 1.0
        }));
    }
    assert_eq!(batch.samples.len(), 6);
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

    for child in [&browser, &artifact] {
        let child_lines = exec_runtime_logging::capture_json_lines("app", || {
            assert_eq!(
                metrics_enabled(child.clone()).unwrap_err().code,
                "forbidden"
            );
            assert_eq!(
                set_metrics_enabled(child.clone(), false).unwrap_err().code,
                "forbidden"
            );
        });
        assert_eq!(child_lines.len(), 2);
    }
}

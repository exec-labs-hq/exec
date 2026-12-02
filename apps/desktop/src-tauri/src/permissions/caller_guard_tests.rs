use super::*;
use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime};
use tauri::{LogicalPosition, LogicalSize, Webview, WebviewBuilder, WebviewWindowBuilder};

#[tauri::command(rename_all = "snake_case")]
async fn guarded_permission_setup(
    webview: crate::ui_webview::CallerWebview<MockRuntime>,
    permission: PermissionKind,
) -> Result<PermissionSnapshot, crate::reliability::ServiceError> {
    request_setup_for_caller(&webview, permission).await
}

struct WebviewRef<'a>(&'a Webview<MockRuntime>);
impl AsRef<Webview<MockRuntime>> for WebviewRef<'_> {
    fn as_ref(&self) -> &Webview<MockRuntime> {
        self.0
    }
}

fn invoke_setup<T: AsRef<Webview<MockRuntime>>>(
    caller: &T,
) -> Result<PermissionSnapshot, serde_json::Value> {
    get_ipc_response(
        caller,
        tauri::webview::InvokeRequest {
            cmd: "guarded_permission_setup".into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: serde_json::json!({ "permission": "microphone" }).into(),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.to_owned(),
        },
    )
    .map(|body| body.deserialize::<PermissionSnapshot>().unwrap())
}

#[test]
fn non_console_and_child_webviews_cannot_request_permission_setup() {
    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![guarded_permission_setup])
        .build(mock_context(noop_assets()))
        .unwrap();
    let _console = WebviewWindowBuilder::new(&app, "console", Default::default())
        .build()
        .unwrap();
    let auth = WebviewWindowBuilder::new(&app, "auth", Default::default())
        .build()
        .unwrap();
    let child_browser = tauri::Manager::get_window(&app, "console")
        .unwrap()
        .add_child(
            WebviewBuilder::new("browser-untrusted", Default::default()),
            LogicalPosition::new(0.0, 0.0),
            LogicalSize::new(100.0, 100.0),
        )
        .unwrap();

    let auth_err = invoke_setup(&auth).expect_err("auth window must be refused");
    let child_err =
        invoke_setup(&WebviewRef(&child_browser)).expect_err("child webview must be refused");
    let lines = exec_runtime_logging::capture_json_lines("test", || {
        let _ = tauri::async_runtime::block_on(request_setup_for_caller(
            auth.as_ref(),
            PermissionKind::Microphone,
        ));
        let _ = tauri::async_runtime::block_on(request_setup_for_caller(
            &child_browser,
            PermissionKind::Microphone,
        ));
    });
    let (auth_err, child_err) = (Some(auth_err), Some(child_err));

    for err in [auth_err.unwrap(), child_err.unwrap()] {
        assert_eq!(err["code"], "forbidden");
        assert_eq!(err["message"], "Open this action from Exec Console.");
        assert_eq!(err["retryable"], false);
    }
    assert_eq!(lines.len(), 2);
    for line in &lines {
        assert_eq!(line["level"], "WARN");
        assert_eq!(line["component"], "permissions");
        assert_eq!(line["kind"], "microphone");
        assert_eq!(line["code"], "forbidden");
        assert_eq!(line["msg"], "permission setup refused outside Exec Console");
    }
}

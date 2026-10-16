use super::*;
use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime};
use tauri::{LogicalPosition, LogicalSize, WebviewBuilder, WebviewWindowBuilder};

#[tauri::command]
fn caller_identity(view: CallerWebview<MockRuntime>) -> String {
    view.label().to_owned()
}

fn fixture() -> (tauri::App<MockRuntime>, tauri::WebviewWindow<MockRuntime>) {
    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![caller_identity])
        .build(mock_context(noop_assets()))
        .unwrap();
    let console = WebviewWindowBuilder::new(&app, "console", Default::default())
        .build()
        .unwrap();
    (app, console)
}

fn child(app: &tauri::App<MockRuntime>, label: &str) -> Webview<MockRuntime> {
    app.get_window("console")
        .unwrap()
        .add_child(
            WebviewBuilder::new(label, Default::default()),
            LogicalPosition::new(0.0, 0.0),
            LogicalSize::new(100.0, 100.0),
        )
        .unwrap()
}

#[test]
fn the_primary_view_lookup_survives_native_child_pages() {
    let (app, _) = fixture();
    assert!(find(app.handle(), "console").is_some());
    let _artifact = child(&app, "artifact-page-test");
    assert!(find(app.handle(), "console").is_some());
}

#[test]
fn the_actual_command_caller_type_accepts_console_with_native_children() {
    let (app, console) = fixture();
    let _artifact = child(&app, "artifact-page-test");
    let result = get_ipc_response(
        &console,
        tauri::webview::InvokeRequest {
            cmd: "caller_identity".into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: tauri::ipc::InvokeBody::default(),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.to_owned(),
        },
    )
    .map(|body| body.deserialize::<String>().unwrap());
    assert_eq!(result, Ok("console".into()));
}

#[test]
fn native_children_do_not_receive_the_host_ui_identity() {
    let (app, console) = fixture();
    let artifact = child(&app, "artifact-page-test");
    let browser = child(&app, "browser-test");
    assert!(is_primary(console.as_ref()));
    assert!(!is_primary(&artifact));
    assert!(!is_primary(&browser));
    assert!(find(app.handle(), "artifact-page-test").is_none());
    assert!(find(app.handle(), "browser-test").is_none());
    assert!(find(app.handle(), "unknown").is_none());
}

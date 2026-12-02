//! Regression tests for dynamic OSS endpoint and rotated token rebinding during provider sync.

use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::net::TcpListener;

use super::api_sync::sync_with;
use super::store::OssProvidersPatch;
use super::sync_test_support::serve;
use super::OssState;

fn write_private_file(path: &std::path::Path, contents: &str) {
    let staging = path.with_extension("tmp");
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    use std::io::Write;
    let mut file = opts.open(&staging).unwrap();
    file.write_all(contents.as_bytes()).unwrap();
    file.sync_all().unwrap();
    fs::rename(&staging, path).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn provider_sync_rebinds_across_endpoint_port_change_and_token_rotation() {
    let dead_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dead_port = dead_listener.local_addr().unwrap().port();
    drop(dead_listener);

    let live_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let live_port = live_listener.local_addr().unwrap().port();

    let dir = tempfile::tempdir().unwrap();
    let endpoint_path = dir.path().join("oss-api.endpoint.json");
    write_private_file(
        &endpoint_path,
        &format!(r#"{{"url":"http://127.0.0.1:{dead_port}","pid":111,"epoch":1}}"#),
    );

    let state = OssState::open_with_env(dir.path(), true, |_| None);
    let initial_token = state.local_token().unwrap();
    let patch: OssProvidersPatch = serde_json::from_value(
        serde_json::json!({"geminiApiKey": "gem-rebind", "openrouterApiKey": "or-rebind"}),
    )
    .unwrap();
    state.apply_patch(patch).unwrap();

    let seen = Arc::new(Mutex::new(Vec::new()));
    let seen_server = seen.clone();
    tokio::spawn(async move {
        serve(live_listener, vec![], seen_server).await;
    });

    let rotated_token = "b".repeat(64);
    let token_path = dir.path().join("oss-local.token");
    let endpoint_for_rotator = endpoint_path.clone();
    let rotated_for_rotator = rotated_token.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(120)).await;
        write_private_file(&token_path, &format!("{rotated_for_rotator}\n"));
        write_private_file(
            &endpoint_for_rotator,
            &format!(r#"{{"url":"http://127.0.0.1:{live_port}","pid":222,"epoch":2}}"#),
        );
    });

    sync_with(&state, None, |_| {}).await;

    assert_ne!(initial_token, rotated_token);
    assert_eq!(state.local_token().as_deref(), Some(rotated_token.as_str()));
    let recorded = seen.lock().unwrap();
    assert_eq!(recorded.len(), 1);
    assert_eq!(recorded[0].authorization, format!("Bearer {rotated_token}"));
    assert_eq!(recorded[0].body["gemini_api_key"], "gem-rebind");
    assert_eq!(recorded[0].body["openrouter_api_key"], "or-rebind");
}

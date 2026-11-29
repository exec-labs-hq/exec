//! Unit tests for `ScopedSandboxProxy`, Podman discrete arg isolation, and `LoopMcpGrant` admission.

use std::sync::Arc;

use exec_domain::store::loops::{LoopMcpGrant, LoopMcpTransport};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use crate::sandbox::mcp_bridge::is_tool_admitted_for_sandbox;
use crate::sandbox::podman::{build_podman_exec_args, build_podman_run_args, PodmanRunSpec};
use crate::sandbox::proxy::{ProxyConfig, ScopedSandboxProxy, UpstreamCredentialSource};

struct TestCreds;
impl UpstreamCredentialSource for TestCreds {
    fn provider_key(&self, harness_id: &str) -> Option<String> {
        match harness_id {
            "claude_code" => Some("sk-ant-real-host-secret".into()),
            "codex" => Some("sk-proj-real-openai-secret".into()),
            _ => None,
        }
    }
    fn runner_lease_bearer(&self) -> Option<String> {
        Some("exec_rl_real_runner_lease".into())
    }
}

#[tokio::test]
async fn scoped_proxy_rejects_foreign_tokens_and_injects_host_secrets() {
    let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let up_addr = upstream.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let Ok((mut s, _)) = upstream.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut b = vec![0u8; 4096];
                let n = s.read(&mut b).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&b[..n]).into_owned();
                let resp_body = serde_json::json!({ "seenHeaders": req }).to_string();
                let http = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                    resp_body.len()
                );
                let _ = s.write_all(http.as_bytes()).await;
            });
        }
    });

    let cfg = ProxyConfig {
        deadline_at_ms: chrono::Utc::now().timestamp_millis() + 60_000,
        pinned_model: Some("claude-sonnet-4-5".into()),
        anthropic_upstream: format!("http://{up_addr}"),
        openai_upstream: format!("http://{up_addr}"),
        cloud_api_upstream: Some(format!("http://{up_addr}")),
    };
    let temporary = tempfile::tempdir().unwrap();
    let mut proxy = ScopedSandboxProxy::start(
        &temporary.path().join("inference.sock"),
        cfg,
        Arc::new(TestCreds),
    )
    .await
    .unwrap();
    let socket_path = proxy.socket_path().to_owned();
    let client = reqwest::Client::builder()
        .unix_socket(socket_path.clone())
        .build()
        .unwrap();

    let bad = client
        .post("http://localhost/anthropic/v1/messages")
        .header("x-api-key", "sbx_tok_wrong")
        .json(&serde_json::json!({"model": "claude-sonnet-4-5"}))
        .send()
        .await
        .unwrap();
    assert_eq!(bad.status().as_u16(), 401);

    let wrong_model = client
        .post("http://localhost/anthropic/v1/messages")
        .header("x-api-key", proxy.sandbox_token())
        .json(&serde_json::json!({"model": "claude-opus-99"}))
        .send()
        .await
        .unwrap();
    assert_eq!(wrong_model.status().as_u16(), 403);

    let ok = client
        .post("http://localhost/anthropic/v1/messages")
        .header("x-api-key", proxy.sandbox_token())
        .json(&serde_json::json!({"model": "claude-sonnet-4-5"}))
        .send()
        .await
        .unwrap();
    assert_eq!(ok.status().as_u16(), 200);
    let text = ok.text().await.unwrap();
    assert!(text.contains("sk-ant-real-host-secret"));
    assert!(!text.contains(proxy.sandbox_token()));
    proxy.shutdown().await;
    assert!(!socket_path.exists());
}

#[test]
fn podman_args_and_mcp_grants_never_expose_host_secrets_or_ungranted_tools() {
    let image = super::tests::verified_fixture_image();
    let spec = PodmanRunSpec {
        run_id: "run_42".into(),
        image: &image,
        scratch_workspace: "/tmp/sbx/workspace".into(),
        workspace_read_only: false,
        mcp_socket_path: "/tmp/sbx/mcp.sock".into(),
        inference_socket_path: "/tmp/sbx/inference.sock".into(),
        claude_base_url: "http://127.0.0.1:17891/anthropic".into(),
        openai_base_url: "http://127.0.0.1:17891/openai".into(),
        sandbox_token: "sbx_tok_ephemeral".into(),
    };
    let args = build_podman_run_args(&spec);
    assert!(args
        .iter()
        .any(|argument| argument == "/tmp/sbx/workspace:/workspace:rw"));
    let read_only = build_podman_run_args(&PodmanRunSpec {
        workspace_read_only: true,
        ..spec.clone()
    });
    assert!(read_only
        .iter()
        .any(|argument| argument == "/tmp/sbx/workspace:/workspace:ro"));
    assert!(!read_only
        .iter()
        .any(|argument| argument == "/tmp/sbx/workspace:/workspace:rw"));
    assert!(args.iter().any(|arg| arg == "--pull=never"));
    assert!(!args
        .iter()
        .any(|arg| arg.contains("allow_host_loopback=true")));
    assert!(args
        .iter()
        .any(|arg| arg == "/tmp/sbx/inference.sock:/run/exec/inference.sock:ro"));
    assert!(args.iter().any(|arg| arg == "--http-proxy=false"));
    assert_eq!(
        &args[args.len() - 5..args.len() - 1],
        [image.id(), "/usr/bin/python3", "-I", "-c"]
    );
    assert!(args.contains(&"--userns=keep-id".to_string()));
    assert!(args.contains(&"--cap-drop=ALL".to_string()));
    assert!(args.contains(&"--security-opt=no-new-privileges".to_string()));
    assert!(args.contains(&"--read-only".to_string()));
    for a in &args {
        assert!(!a.contains("execd.sock") && !a.contains("vault.key") && !a.contains("exec_rl_"));
    }
    let exec_args = build_podman_exec_args(
        "cid1",
        "codex",
        Some("gpt-5.2-codex"),
        Some("high"),
        Some("cap_tok"),
        "fix tests",
    );
    assert!(exec_args.contains(&"EXEC_MCP_TOKEN=cap_tok".to_string()));

    let grant = LoopMcpGrant {
        id: "g1".into(),
        user_id: "u1".into(),
        loop_id: "l1".into(),
        server_id: "linear".into(),
        transport: LoopMcpTransport::Http,
        endpoint_or_command: "https://mcp.linear.app".into(),
        args: vec![],
        allowed_effects: vec!["list_issues".into()],
        secret_ref: None,
        version: 1,
        revoked_at_ms: None,
        created_at_ms: 1,
        updated_at_ms: 1,
    };
    let grants = std::slice::from_ref(&grant);
    assert!(is_tool_admitted_for_sandbox("loop_report", grants));
    assert!(is_tool_admitted_for_sandbox("linear__list_issues", grants));
    assert!(!is_tool_admitted_for_sandbox(
        "linear__delete_issue",
        grants
    ));
    assert!(!is_tool_admitted_for_sandbox("github__create_pr", grants));
    assert!(is_tool_admitted_for_sandbox("video_render_start", grants));
    assert!(is_tool_admitted_for_sandbox("browser_open", grants));
    assert!(!is_tool_admitted_for_sandbox("computer_open", grants));
    assert!(
        crate::sandbox::mcp_bridge::sandbox_tool_denial_reason("computer_open", grants)
            .unwrap()
            .contains("no desktop display exists in the sandbox")
    );
}

#[test]
fn scoped_mcp_bridge_shortens_overlong_unix_socket_paths() {
    let tmp = tempfile::tempdir().unwrap();
    let store = std::sync::Arc::new(exec_domain::store::Store::open_in_memory().unwrap());
    let overlong = tmp
        .path()
        .join("a".repeat(80))
        .join("b".repeat(80))
        .join("mcp.sock");
    assert!(overlong.as_os_str().len() > 150);
    let bridge = crate::sandbox::mcp_bridge::ScopedMcpBridge::bind(
        overlong,
        tmp.path().join("upstream.sock"),
        store,
        "u1".into(),
        None,
    )
    .unwrap();
    assert!(bridge.socket_path().as_os_str().len() <= 92);
    assert!(bridge.socket_path().exists());
}

#[test]
fn mcp_shutdown_closes_an_admitted_idle_connection() {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::time::Duration;

    let temp = tempfile::tempdir().unwrap();
    let upstream_path = temp.path().join("upstream.sock");
    let upstream = UnixListener::bind(&upstream_path).unwrap();
    let store = Arc::new(exec_domain::store::Store::open_in_memory().unwrap());
    let mut relay = crate::sandbox::mcp_bridge::ScopedMcpBridge::bind(
        temp.path().join("relay.sock"),
        upstream_path,
        store,
        "u1".to_owned(),
        None,
    )
    .unwrap();
    let mut client = UnixStream::connect(relay.socket_path()).unwrap();
    client
        .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}\n")
        .unwrap();
    let (upstream, _) = upstream.accept().unwrap();
    upstream
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();
    let mut request = String::new();
    BufReader::new(&upstream).read_line(&mut request).unwrap();
    assert!(request.contains("ping"));

    client
        .set_read_timeout(Some(Duration::from_millis(250)))
        .unwrap();
    let path = relay.socket_path().to_owned();
    relay.shutdown();

    assert!(!path.exists());
    assert_eq!(client.read(&mut [0]).unwrap(), 0);
    assert_eq!((&upstream).read(&mut [0]).unwrap(), 0);
}

#[test]
fn read_only_worker_tools_preserve_reads_and_results_while_refusing_filesystem_effects() {
    use super::mcp_bridge::read_only_tool_denial;
    for tool in [
        "artifact_open",
        "artifact_write",
        "artifact_publish",
        "canvas_apply",
        "video_render_start",
        "video_project_package",
        "linear__list_issues",
    ] {
        assert!(read_only_tool_denial(tool).is_some(), "allowed {tool}");
    }
    for tool in [
        "artifact_list",
        "artifact_read",
        "canvas_read",
        "canvas_call",
        "video_timeline_read",
        "orchestration_send",
    ] {
        assert!(read_only_tool_denial(tool).is_none(), "blocked {tool}");
    }
}

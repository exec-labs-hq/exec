//! Shared real-SSH `/usr/bin/ssh` -> `execd ssh-stdio` connector for `ssh_live_e2e`.

#[allow(dead_code)]
pub mod sandbox_fixture;

use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_daemon::client::{ConnectionOptions, DaemonClient};
use exec_daemon::runner::verify_ed25519_base64;
use exec_daemon::wire::WirePrincipal;
use exec_domain::store::PublicUser;
use serde_json::{json, Value};

#[derive(Clone, Debug)]
pub struct LiveSshEndpoint {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub key_path: String,
    pub known_hosts: String,
}

pub fn connect_real_ssh_daemon(
    ep: &LiveSshEndpoint,
    user_id: &str,
    nonce: &str,
) -> Result<(DaemonClient, Value), String> {
    let mut child = Command::new("/usr/bin/ssh")
        .args([
            "-T",
            "-o",
            "BatchMode=yes",
            "-o",
            "ForwardAgent=no",
            "-o",
            "ClearAllForwardings=yes",
            "-o",
            "PermitLocalCommand=no",
            "-o",
            "ConnectTimeout=8",
            "-o",
            "StrictHostKeyChecking=yes",
            "-o",
            &format!("UserKnownHostsFile={}", ep.known_hosts),
            "-p",
            &ep.port.to_string(),
            "-l",
            &ep.user,
            "-i",
            &ep.key_path,
            "--",
            &ep.host,
            "~/.local/share/exec/runner/current/bin/execd",
            "ssh-stdio",
            "--data-root",
            "~/.local/share/exec/data",
            "--nonce",
            nonce,
            "--bind-owner",
            user_id,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("spawn ssh: {e}"))?;

    let stdin = child.stdin.take().ok_or("missing stdin")?;
    let stdout = child.stdout.take().ok_or("missing stdout")?;
    let mut reader = BufReader::new(stdout);
    let mut preamble_line = String::new();
    reader
        .read_line(&mut preamble_line)
        .map_err(|e| format!("read preamble: {e}"))?;
    if preamble_line.trim().is_empty() {
        let _ = child.kill();
        let _ = child.wait();
        return Err("ssh exited before preamble".into());
    }
    let preamble: Value =
        serde_json::from_str(preamble_line.trim()).map_err(|e| format!("bad preamble: {e}"))?;
    assert_eq!(preamble["type"], "exec_ssh_ready");
    let inst = preamble["runnerInstanceId"].as_str().ok_or("no instance")?;
    let pub_key = preamble["publicKey"].as_str().ok_or("no pubkey")?;
    let sig = preamble["signature"].as_str().ok_or("no sig")?;
    let token = preamble["channelToken"].as_str().ok_or("no token")?;
    let msg = format!("exec-ssh-hello-v1:{inst}:{nonce}");
    assert!(
        verify_ed25519_base64(pub_key, msg.as_bytes(), sig),
        "Ed25519 runner PoP verification failed"
    );

    let child_arc = Arc::new(Mutex::new(child));
    let reap_ref = child_arc;
    let opts = ConnectionOptions {
        principal: Some(WirePrincipal {
            user_id: user_id.into(),
            user: Some(PublicUser {
                id: user_id.into(),
                email: format!("{user_id}@exec.test"),
                email_verified: true,
                display_name: "SSH E2E".into(),
                given_name: "SSH".into(),
                family_name: "E2E".into(),
                avatar_url: String::new(),
            }),
            organization_id: None,
            organization_role: None,
        }),
        session_epoch: 1,
        credential_responder: None,
        shell_effect_responder: None,
        tool_provider: None,
    };
    let client =
        DaemonClient::connect_streams_with_teardown(reader, stdin, token, opts, move || {
            if let Ok(mut c) = reap_ref.lock() {
                let _ = c.kill();
                let _ = c.wait();
            }
        })
        .map_err(|e| format!("connect_streams: {e}"))?;
    Ok((client, preamble))
}

pub fn wait_register_repo(client: &DaemonClient, path: &str, corr: &str) -> String {
    let reg = client
        .call(
            "start_register_repository",
            json!({ "path": path }),
            corr,
            15_000,
        )
        .expect("start_register_repository");
    let op_id = reg["id"]
        .as_str()
        .or_else(|| reg["operationId"].as_str())
        .expect("operation id");
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
        let snap = client
            .call("get_operation", json!({ "id": op_id }), corr, 10_000)
            .or_else(|_| {
                client.call(
                    "get_operation",
                    json!({ "operation_id": op_id }),
                    corr,
                    10_000,
                )
            })
            .expect("get_operation");
        if snap["state"] == "succeeded" {
            return snap["result"]["id"].as_str().expect("repo id").to_owned();
        }
        assert!(
            !matches!(
                snap["state"].as_str(),
                Some("failed" | "cancelled" | "timed_out")
            ),
            "register repository failed: {snap}"
        );
        assert!(Instant::now() < deadline, "register timed out: {snap}");
        std::thread::sleep(Duration::from_millis(80));
    }
}

pub fn ensure_worktree_thread(client: &DaemonClient, repo_id: &str) -> (String, String) {
    let ws = client
        .call("load_workspace", json!({}), "ws-1", 10_000)
        .unwrap();
    if let Some(t) = ws["threads"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["repositoryId"] == repo_id)
    {
        return (
            t["id"].as_str().unwrap().into(),
            t["worktreePath"].as_str().unwrap().into(),
        );
    }
    let started = client
        .call(
            "start_create_worktree",
            json!({ "repository_id": repo_id, "title": "SSH VM Worktree" }),
            "wt-1",
            15_000,
        )
        .unwrap();
    let op_id = started["id"]
        .as_str()
        .or_else(|| started["operationId"].as_str())
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let snap = client
            .call(
                "get_operation",
                json!({ "operation_id": op_id }),
                "wt-op",
                10_000,
            )
            .or_else(|_| client.call("get_operation", json!({ "id": op_id }), "wt-op", 10_000))
            .unwrap();
        if snap["state"] == "succeeded" {
            let res = &snap["result"];
            return (
                res["id"].as_str().unwrap().into(),
                res["worktreePath"].as_str().unwrap().into(),
            );
        }
        assert!(
            !matches!(
                snap["state"].as_str(),
                Some("failed" | "cancelled" | "timed_out")
            ),
            "create worktree failed: {snap}"
        );
        assert!(Instant::now() < deadline, "create worktree timed out");
        std::thread::sleep(Duration::from_millis(80));
    }
}

#[allow(dead_code)]
pub fn decode_pty_payload(payload: &Value) -> String {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine as _;
    payload
        .as_str()
        .and_then(|s| STANDARD.decode(s).ok())
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_else(|| payload.to_string())
}

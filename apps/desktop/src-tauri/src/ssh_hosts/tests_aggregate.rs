//! Multi-host `SshHostRouter` round-trip, identical-path/ID isolation, and offline-cache tests.

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::sync::Arc;
use std::thread;

use exec_daemon::client::{ConnectionOptions, DaemonClient};
use exec_daemon::wire::WirePrincipal;
use exec_domain::store::PublicUser;
use exec_protocol::EXEC_PROTOCOL_VERSION;
use serde_json::{json, Value};
use tempfile::TempDir;

use crate::auth::{ActiveOrganization, AuthService};

use super::catalog::{SshHostCatalog, StoredSshHost};
use super::endpoint::validate_endpoint_fields;
use super::router::SshHostRouter;
use super::types::{SshAuthMethod, SshHostConnectInput};

pub(super) fn spawn_fake_daemon(label: &'static str) -> (Arc<DaemonClient>, UnixStream) {
    spawn_fake_daemon_with(label, |_| {})
}

pub(super) fn spawn_fake_daemon_with(
    label: &'static str,
    before_reply: impl Fn(&str) + Send + 'static,
) -> (Arc<DaemonClient>, UnixStream) {
    let (client_sock, server_sock) = UnixStream::pair().unwrap();
    let client_read = client_sock.try_clone().unwrap();
    let server_control = server_sock.try_clone().unwrap();
    let mut reader = BufReader::new(server_sock.try_clone().unwrap());
    let mut writer = server_sock;

    thread::spawn(move || {
        let mut line = String::new();
        if reader
            .read_line(&mut line)
            .ok()
            .filter(|n| *n > 0)
            .is_none()
        {
            return;
        }
        let _ = writeln!(
            writer,
            "{}",
            json!({ "t": "auth_ack", "connection_id": label })
        );
        line.clear();
        if reader
            .read_line(&mut line)
            .ok()
            .filter(|n| *n > 0)
            .is_none()
        {
            return;
        }
        let ack =
            json!({ "t": "hello_ack", "version": EXEC_PROTOCOL_VERSION, "connection_id": label });
        let _ = writeln!(writer, "{ack}");
        loop {
            line.clear();
            if reader
                .read_line(&mut line)
                .ok()
                .filter(|n| *n > 0)
                .is_none()
            {
                return;
            }
            let Ok(frame) = serde_json::from_str::<Value>(&line) else {
                return;
            };
            match frame.get("t").and_then(Value::as_str) {
                Some("subscribe") => {
                    let sub_id = frame["subscription_id"].as_str().unwrap_or("sub");
                    let sub = json!({
                        "t": "subscribed", "subscription_id": sub_id,
                        "delivery": "durable_state", "resumable": true, "snapshot_required": false
                    });
                    let _ = writeln!(writer, "{sub}");
                }
                Some("request") => {
                    let corr = frame["correlation_id"].as_str().unwrap_or("c1");
                    let op = frame["operation"]["name"].as_str().unwrap_or("");
                    before_reply(op);
                    let result = build_fake_reply(label, op, &frame["operation"]["payload"]);
                    let _ = writeln!(
                        writer,
                        "{}",
                        json!({ "t": "response", "correlation_id": corr, "result": result })
                    );
                }
                _ => {}
            }
        }
    });

    let principal = WirePrincipal {
        user_id: "user_1".into(),
        user: None,
        organization_id: None,
        organization_role: None,
    };
    let opts = ConnectionOptions::signed_in(principal);
    let client = DaemonClient::connect_streams(client_read, client_sock, "tok", opts).unwrap();
    (Arc::new(client), server_control)
}

fn build_fake_reply(label: &str, op: &str, payload: &Value) -> Value {
    match op {
        "remote_tool_action"
            if label == "consent-runner"
                && (payload["action"] == "computer_stop"
                    || (payload["action"] == "computer_set_opt_in"
                        && payload["enabled"] == false)) =>
        {
            json!({ "optInEnabled": false, "active": false, "ready": true })
        }
        "load_workspace" => json!({
            "version": 1,
            "repositories": [{ "id": "repo-1", "name": format!("app-{label}"), "path": "/home/ubuntu/app", "baseBranch": "main", "origin": "local" }],
            "threads": [{ "id": "wt-main", "repositoryId": "repo-1", "title": "Main", "branch": "main", "worktreePath": "/home/ubuntu/app", "state": "active" }]
        }),
        "loop_list" => json!([{
            "loopId": "loop-1", "repositoryId": "repo-1", "repositoryName": format!("app-{label}"),
            "name": format!("Nightly-{label}"), "state": "enabled"
        }]),
        "read_file" => {
            json!({ "host": label, "seenPath": payload["path"], "path": payload["path"], "content": "ok" })
        }
        _ => json!({ "ok": true }),
    }
}

pub(super) fn signed_in_auth(user_id: &str) -> Arc<AuthService> {
    let auth = AuthService::new();
    let user = PublicUser {
        id: user_id.into(),
        email: "u@example.com".into(),
        email_verified: true,
        display_name: "User".into(),
        given_name: "U".into(),
        family_name: "S".into(),
        avatar_url: String::new(),
    };
    let org = ActiveOrganization {
        id: Some("org_1".into()),
        role: Some("org:admin".into()),
    };
    auth.synchronize(
        "tok_valid".into(),
        chrono::Utc::now().timestamp() + 3600,
        user,
        org,
    )
    .unwrap();
    auth
}

pub(super) fn attach_fake_host(
    router: &Arc<SshHostRouter>,
    port: u16,
    client: Arc<DaemonClient>,
) -> StoredSshHost {
    let input = SshHostConnectInput {
        host_id: None,
        label: format!("Host-{port}"),
        hostname: "127.0.0.1".into(),
        username: "ubuntu".into(),
        port,
        auth_method: SshAuthMethod::Agent,
        expected_fingerprint: "SHA256:fixture".into(),
        accept_fingerprint_change: false,
        identity_file: None,
        ssh_config_alias: None,
    };
    let endpoint = validate_endpoint_fields(
        &input.hostname,
        &input.username,
        port,
        input.auth_method,
        None,
    )
    .unwrap();
    let (_, stored) = router
        .catalog()
        .upsert_for_connect("user_1", &input, &endpoint, 100)
        .unwrap();
    let (stamp, ()) = router
        .reserve_connection("user_1", router.auth.transition_epoch(), || {
            Ok((stored.id.clone(), ()))
        })
        .unwrap();
    router
        .install_connected_client(&stamp, client, || Ok(()))
        .unwrap();
    stored
}

#[test]
fn router_isolates_two_hosts_with_identical_ids_and_retains_stale_cache_on_disconnect() {
    let dir = TempDir::new().unwrap();
    let home = dir.path().join("home");
    std::fs::create_dir_all(home.join(".ssh")).unwrap();
    let catalog = Arc::new(SshHostCatalog::open(&dir.path().join("data"), &home).unwrap());
    let auth = signed_in_auth("user_1");

    let (local_client, _local_srv) = spawn_fake_daemon("local");
    let (client_a, _srv_a) = spawn_fake_daemon("hostA");
    let (client_b, _srv_b) = spawn_fake_daemon("hostB");
    let router = SshHostRouter::new_for_test(auth, catalog.clone(), local_client);

    let host_a = attach_fake_host(&router, 2222, client_a);
    let host_b = attach_fake_host(&router, 2223, client_b);

    let ws = router
        .route_unary(None, "load_workspace", json!({}))
        .unwrap();
    let repos = ws["repositories"].as_array().unwrap();
    assert_eq!(repos.len(), 3);
    assert_eq!(repos[0]["id"], "repo-1");
    assert_eq!(repos[1]["id"], format!("{}__repo-1", host_a.id));
    assert_eq!(repos[2]["id"], format!("{}__repo-1", host_b.id));
    assert_eq!(
        repos[1]["path"],
        format!("/__exec_ssh__/{}/home/ubuntu/app", host_a.id)
    );
    assert_eq!(
        repos[2]["path"],
        format!("/__exec_ssh__/{}/home/ubuntu/app", host_b.id)
    );
    let loops = router.route_unary(None, "loop_list", json!({})).unwrap();
    assert_eq!(loops.as_array().unwrap().len(), 3);

    let read_a = router
        .route_unary(None, "read_file", json!({ "path": repos[1]["path"] }))
        .unwrap();
    let read_b = router
        .route_unary(None, "read_file", json!({ "path": repos[2]["path"] }))
        .unwrap();
    assert_eq!(read_a["host"], "hostA");
    assert_eq!(read_a["seenPath"], "/home/ubuntu/app");
    assert_eq!(read_b["host"], "hostB");

    let finder_err = router
        .route_unary(
            None,
            "reveal_in_finder",
            json!({ "path": repos[1]["path"] }),
        )
        .unwrap_err();
    assert_eq!(finder_err.code, "unsupported_on_ssh_host");

    router.disconnect_host("user_1", &host_a.id).unwrap();
    let ws_off = router
        .route_unary(None, "load_workspace", json!({}))
        .unwrap();
    assert_eq!(ws_off["repositories"].as_array().unwrap().len(), 3);
    let loops_off = router.route_unary(None, "loop_list", json!({})).unwrap();
    assert_eq!(loops_off.as_array().unwrap().len(), 3);
    let offline_err = router
        .route_unary(None, "read_file", json!({ "path": repos[1]["path"] }))
        .unwrap_err();
    assert_eq!(offline_err.code, "host_disconnected");
}

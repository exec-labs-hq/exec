//! Synthetic client coverage of the production SSH stdio entry point.

use std::io::{BufRead, BufReader};
use std::net::Shutdown as SocketShutdown;
use std::os::unix::net::UnixStream;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::client::{connect, ConnectionOptions, DaemonClient, DaemonClientError};
use crate::runner::bridge_ssh_stdio;
use crate::supervise::Shutdown;
use crate::transport::token::ChannelToken;
use crate::wire::WirePrincipal;

struct DaemonFixture {
    shutdown: std::sync::Arc<Shutdown>,
    server: Option<JoinHandle<std::io::Result<()>>>,
}

impl Drop for DaemonFixture {
    fn drop(&mut self) {
        self.shutdown.request();
        if let Some(server) = self.server.take() {
            let _ = server.join();
        }
    }
}

#[test]
fn ssh_stdio_routes_only_reviewed_runner_requests() {
    let root = tempfile::tempdir().unwrap();
    let mut daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
    daemon.services.headless_runner = true;
    let local_socket = daemon.socket_path.clone();
    let shutdown = Shutdown::new();
    let serve_shutdown = shutdown.clone();
    let _fixture = DaemonFixture {
        shutdown,
        server: Some(thread::spawn(move || super::serve(daemon, serve_shutdown))),
    };
    let start = Instant::now();
    while !local_socket.exists() {
        assert!(
            start.elapsed() < Duration::from_secs(2),
            "local listener did not start"
        );
        thread::sleep(Duration::from_millis(10));
    }

    let principal = WirePrincipal {
        user_id: "runner-fixture-owner".into(),
        user: None,
        organization_id: None,
        organization_role: None,
    };
    let local_token = ChannelToken::read(root.path()).unwrap();
    let local = connect(&local_socket, &local_token, principal.clone()).unwrap();
    assert!(local
        .call(
            "storage_backup_preferences",
            json!({}),
            "local-preference",
            2_000
        )
        .is_ok());

    let (client_io, bridge_io) = UnixStream::pair().unwrap();
    client_io
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let data_root = root.path().to_owned();
    let bridge = thread::spawn(move || {
        bridge_ssh_stdio(
            &data_root,
            Some("runner-fixture"),
            bridge_io.try_clone().unwrap(),
            bridge_io,
        )
    });
    let mut reader = BufReader::new(client_io.try_clone().unwrap());
    let mut banner = String::new();
    reader.read_line(&mut banner).unwrap();
    let banner: Value = serde_json::from_str(&banner).unwrap();
    let ssh_token = banner["channelToken"].as_str().unwrap();
    let close = client_io.try_clone().unwrap();
    let client = DaemonClient::connect_streams_with_teardown(
        reader,
        client_io,
        ssh_token,
        ConnectionOptions::signed_in(principal),
        move || {
            let _ = close.shutdown(SocketShutdown::Both);
        },
    )
    .unwrap();

    assert!(client
        .call(
            "get_repository_defaults",
            json!({}),
            "runner-defaults",
            2_000
        )
        .is_ok());
    assert!(client
        .stream_call("pty_close", json!({ "id": "unused-fixture-terminal" }))
        .is_ok());
    let restricted_unary = client.call(
        "storage_backup_preferences",
        json!({}),
        "runner-preference",
        2_000,
    );
    let restricted_stream = client.stream_call(
        "studio_canvas_harness_close",
        json!({ "session_id": "unused-fixture-studio" }),
    );
    client.close();
    bridge.join().unwrap().unwrap();
    assert_eq!(
        (
            service_error_code(restricted_unary).as_deref(),
            service_error_code(restricted_stream).as_deref()
        ),
        (Some("local_only"), Some("local_only")),
    );
    assert_ne!(
        ssh_token, local_token,
        "the SSH banner must carry only its own channel token"
    );
}

fn service_error_code(response: Result<Value, DaemonClientError>) -> Option<String> {
    let Err(DaemonClientError::Operation(error)) = response else {
        return None;
    };
    serde_json::to_value(error)
        .ok()?
        .pointer("/detail/service_error/code")?
        .as_str()
        .map(str::to_owned)
}

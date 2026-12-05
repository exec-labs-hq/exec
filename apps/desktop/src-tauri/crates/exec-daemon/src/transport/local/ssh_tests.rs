//! Synthetic client coverage of the production SSH stdio entry point.

use std::io::{self, BufRead, BufReader, ErrorKind, Read};
use std::net::Shutdown as SocketShutdown;
use std::os::unix::net::UnixStream;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::client::{ConnectionOptions, DaemonClient, DaemonClientError};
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
    let principal = WirePrincipal {
        user_id: "runner-fixture-owner".into(),
        user: None,
    };
    let local_token = ChannelToken::read(root.path()).unwrap();
    let deadline = Instant::now() + Duration::from_secs(2);
    let local_socket = wait_for_listener(deadline, || UnixStream::connect(&local_socket)).unwrap();
    let local_reader = BufReader::new(local_socket.try_clone().unwrap());
    let local = connect_fixture(
        local_reader,
        local_socket,
        &local_token,
        principal.clone(),
        deadline,
    )
    .unwrap();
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
    let client = connect_fixture(
        reader,
        client_io,
        ssh_token,
        principal,
        Instant::now() + Duration::from_secs(2),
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

fn wait_for_listener<T>(
    deadline: Instant,
    mut attempt: impl FnMut() -> io::Result<T>,
) -> io::Result<T> {
    loop {
        match attempt() {
            Err(error)
                if matches!(
                    error.kind(),
                    ErrorKind::ConnectionRefused | ErrorKind::NotFound
                ) =>
            {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return Err(error);
                }
                thread::sleep(remaining.min(Duration::from_millis(10)));
            }
            result => return result,
        }
    }
}

fn connect_fixture<R: Read + Send + 'static>(
    reader: R,
    writer: UnixStream,
    token: &str,
    principal: WirePrincipal,
    deadline: Instant,
) -> Result<DaemonClient, DaemonClientError> {
    let close = writer.try_clone().unwrap();
    let watchdog_socket = close.try_clone().unwrap();
    let (complete, pending) = std::sync::mpsc::channel::<()>();
    let watchdog = thread::spawn(move || {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if pending.recv_timeout(remaining) == Err(std::sync::mpsc::RecvTimeoutError::Timeout) {
            let _ = watchdog_socket.shutdown(SocketShutdown::Both);
            return true;
        }
        false
    });
    let connection = DaemonClient::connect_streams_with_teardown(
        reader,
        writer,
        token,
        ConnectionOptions::signed_in(principal),
        move || {
            let _ = close.shutdown(SocketShutdown::Both);
        },
    );
    let completed_at = Instant::now();
    drop(complete);
    if watchdog.join().unwrap() || completed_at >= deadline {
        if let Ok(connection) = connection {
            connection.close();
        }
        return Err(DaemonClientError::Timeout);
    }
    connection
}

#[test]
fn ssh_fixture_does_not_retry_permanent_startup_errors() {
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut results = [Err(io::Error::from(ErrorKind::PermissionDenied)), Ok(())].into_iter();
    let error = wait_for_listener(deadline, || results.next().unwrap()).unwrap_err();
    assert_eq!(error.kind(), ErrorKind::PermissionDenied);
    assert!(results.next().is_some());

    let mut results = [
        Err(io::Error::from(ErrorKind::NotFound)),
        Err(io::Error::from(ErrorKind::ConnectionRefused)),
        Ok(7),
    ]
    .into_iter();
    assert_eq!(
        wait_for_listener(deadline, || results.next().unwrap()).unwrap(),
        7
    );
}

#[test]
fn ssh_fixture_bounds_a_silent_handshake() {
    let (client, peer) = UnixStream::pair().unwrap();
    let reader = BufReader::new(client.try_clone().unwrap());
    let (complete, cleanup) = std::sync::mpsc::channel::<()>();
    let server = thread::spawn(move || {
        let mut line = String::new();
        BufReader::new(peer.try_clone().unwrap())
            .read_line(&mut line)
            .unwrap();
        assert!(!line.is_empty());
        let _ = cleanup.recv_timeout(Duration::from_secs(3));
        drop(peer);
    });
    let principal = WirePrincipal {
        user_id: "runner-fixture-owner".into(),
        user: None,
    };
    let result = connect_fixture(
        reader,
        client,
        "fixture-token",
        principal,
        Instant::now() + Duration::from_millis(300),
    );
    drop(complete);
    server.join().unwrap();
    assert!(matches!(result, Err(DaemonClientError::Timeout)));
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

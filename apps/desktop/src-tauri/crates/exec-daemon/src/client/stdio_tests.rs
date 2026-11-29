use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Duration;

use exec_protocol::EXEC_PROTOCOL_VERSION;

use super::*;
use crate::wire::WirePrincipal;

fn fixture() -> (UnixStream, UnixStream) {
    UnixStream::pair().expect("socket pair")
}

fn accept_stdio(peer: &mut UnixStream) -> BufReader<UnixStream> {
    let mut reader = BufReader::new(peer.try_clone().expect("clone server socket"));
    let mut line = String::new();
    reader.read_line(&mut line).expect("auth frame");
    writeln!(
        peer,
        "{}",
        serde_json::json!({ "t": "auth_ack", "connection_id": "conn_stdio_1" })
    )
    .expect("auth ack");
    line.clear();
    reader.read_line(&mut line).expect("hello frame");
    writeln!(
        peer,
        "{}",
        serde_json::json!({
            "t": "hello_ack",
            "version": EXEC_PROTOCOL_VERSION,
            "connection_id": "conn_stdio_1"
        })
    )
    .expect("hello ack");
    reader
}

fn owner() -> ConnectionOptions {
    ConnectionOptions::signed_in(WirePrincipal {
        user_id: "user_1".into(),
        user: None,
        organization_id: None,
        organization_role: None,
    })
}

#[test]
fn stdio_disconnect_wakes_pending_calls_and_runs_teardown() {
    let (client_sock, mut server_sock) = fixture();
    let client_read = client_sock.try_clone().expect("clone client");
    let server = thread::spawn(move || {
        let mut reader = accept_stdio(&mut server_sock);
        reader.read_line(&mut String::new()).expect("unary request");
    });

    let closed_flag = Arc::new(AtomicBool::new(false));
    let closed_clone = closed_flag.clone();
    let (started_tx, started_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let release_rx = Mutex::new(release_rx);
    let client = DaemonClient::connect_streams_with_teardown(
        client_read,
        client_sock,
        "tok_test",
        owner(),
        move || {
            let _ = started_tx.send(());
            let _ = release_rx
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(5));
            closed_clone.store(true, Ordering::Release);
        },
    )
    .expect("stdio handshake");

    let (result_tx, result_rx) = mpsc::channel();
    let caller = thread::spawn(move || {
        let result = client.call("load_workspace", serde_json::json!({}), "idem-1", 10_000);
        let _ = result_tx.send(result);
    });
    started_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("teardown started");
    let early_result = result_rx.recv_timeout(Duration::from_millis(150));
    let _ = release_tx.send(());
    let returned_early = early_result.is_ok();
    let result = early_result.unwrap_or_else(|_| {
        result_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("pending call returned")
    });
    caller.join().unwrap();
    server.join().unwrap();
    assert!(
        !returned_early,
        "pending call returned before teardown finished"
    );
    assert!(matches!(result, Err(DaemonClientError::Transport(_))));
    assert!(closed_flag.load(Ordering::Acquire));
}

#[test]
fn stdio_request_timeout_leaves_the_connection_open_for_later_calls() {
    let (client_sock, mut server_sock) = fixture();
    let client_read = client_sock.try_clone().expect("clone client");
    let server = thread::spawn(move || {
        let mut reader = accept_stdio(&mut server_sock);
        let mut line = String::new();
        reader.read_line(&mut line).expect("first unary request");
        line.clear();
        reader.read_line(&mut line).expect("second unary request");
        let request: serde_json::Value = serde_json::from_str(&line).expect("valid request");
        let response = crate::protocol_io::success(
            request["correlation_id"].as_str().unwrap().to_owned(),
            serde_json::json!({ "received": true }),
        );
        crate::transport::frame::write_frame(&mut server_sock, &response)
            .expect("second unary response");
    });

    let client = DaemonClient::connect_streams(client_read, client_sock, "tok_test", owner())
        .expect("stdio handshake");
    let delayed = client.call("load_workspace", serde_json::json!({}), "slow", 25);
    let replied = client.call("load_workspace", serde_json::json!({}), "fast", 5_000);
    server.join().expect("server thread");
    assert_eq!(
        replied.expect("second call result"),
        serde_json::json!({ "received": true })
    );
    assert!(delayed.is_err());
    assert!(!matches!(delayed, Err(DaemonClientError::Transport(_))));
}

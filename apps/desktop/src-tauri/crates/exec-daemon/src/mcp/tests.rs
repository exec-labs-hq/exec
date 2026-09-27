//! The listener as an agent's stub meets it: a real socket in a data root.

use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use exec_mcp_hub::Hub;
use serde_json::{json, Value};

use crate::supervise::Shutdown;

/// A fresh directory per call. A counter, not the clock: tests run in
/// parallel, and the clock can return the same instant to two of them.
fn scratch_socket() -> PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let root = std::env::temp_dir().join(format!(
        "execd-mcp-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::create_dir_all(&root).unwrap();
    root.join(super::SOCKET_NAME)
}

fn exchange(stream: &mut UnixStream, input: &mut BufReader<UnixStream>, message: Value) -> Value {
    let mut line = serde_json::to_vec(&message).unwrap();
    line.push(b'\n');
    stream.write_all(&line).unwrap();
    let mut reply = String::new();
    input.read_line(&mut reply).unwrap();
    serde_json::from_str(&reply).unwrap()
}

#[test]
fn serves_a_user_only_socket_and_removes_it_on_shutdown() {
    let socket = scratch_socket();
    let shutdown = Shutdown::new();
    let listener = super::spawn(socket.clone(), Hub::new(), shutdown.clone()).unwrap();

    let mode = std::fs::metadata(&socket).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600, "only this user may connect");

    let mut stream = UnixStream::connect(&socket).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut input = BufReader::new(stream.try_clone().unwrap());
    assert_eq!(
        exchange(&mut stream, &mut input, json!({"t":"hello","v":1})),
        json!({"t":"welcome","v":1})
    );
    let init = exchange(
        &mut stream,
        &mut input,
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}),
    );
    assert_eq!(init["result"]["serverInfo"]["name"], "exec");

    shutdown.request();
    let started = Instant::now();
    listener.join().unwrap();
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "shutdown is prompt"
    );
    assert!(!socket.exists(), "the socket is removed on shutdown");
    let mut rest = String::new();
    let _ = input.read_line(&mut rest);
    assert!(rest.is_empty(), "open sessions end with the daemon");
}

#[test]
fn a_stale_socket_file_does_not_block_startup() {
    let socket = scratch_socket();
    std::fs::write(&socket, b"left behind by a crash").unwrap();
    let shutdown = Shutdown::new();
    let listener = super::spawn(socket.clone(), Hub::new(), shutdown.clone()).unwrap();
    assert!(UnixStream::connect(&socket).is_ok());
    shutdown.request();
    listener.join().unwrap();
}

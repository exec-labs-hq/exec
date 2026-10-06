//! End-to-end proof of the local transport.
//!
//! It boots a real daemon on a temporary root, connects a client over the
//! socket, and exercises the M6 gate: token-gated auth, a representative unary
//! success, a typed refusal for an unsupported operation, a subscription, and
//! owner-scoped event streaming that mirrors the PTY delivery path. It then
//! requests shutdown and confirms the drain runs.

use std::io::BufReader;
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use exec_domain::event_sink::{EventScope, EventSink};
use exec_domain::SubscriberId;
use exec_protocol::EXEC_PROTOCOL_VERSION;

use crate::transport::frame::{read_frame, write_frame};

fn scratch_root() -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "execd-e2e-{}-{}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn connect(path: &std::path::Path) -> UnixStream {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Ok(stream) = UnixStream::connect(path) {
            return stream;
        }
        assert!(Instant::now() < deadline, "socket never became connectable");
        thread::sleep(Duration::from_millis(20));
    }
}

fn read_next(reader: &mut BufReader<UnixStream>) -> serde_json::Value {
    read_frame(reader)
        .expect("read frame")
        .expect("stream closed before a frame arrived")
}

#[test]
fn daemon_boot_publishes_the_complete_planning_skill_to_a_fresh_compatible_home() {
    let root = scratch_root();
    let home = root.join("home");
    std::fs::create_dir_all(home.join(".agents")).expect("create compatible agent home");
    let config = crate::boot::DaemonBootConfig::new(root.join("data"), home.clone());

    let daemon = crate::boot::boot_with_config(&config).expect("boot");

    let skill = home.join(".agents/skills/exec-planner-guide");
    assert!(std::fs::read_to_string(skill.join("SKILL.md"))
        .expect("planning skill entrypoint")
        .contains("# Planner guide"));
    assert!(std::fs::read_to_string(skill.join("artifact-contract.md"))
        .expect("planning artifact contract")
        .contains(".exec/plans/<KEY>-<slug>/"));
    assert!(skill.join("planning-driver.py").is_file());
    assert!(std::fs::read_to_string(skill.join("plan_store.py"))
        .expect("planning skill store module")
        .contains("EXEC_PLANNING_DIR"));

    drop(daemon);
    std::fs::remove_dir_all(root).expect("remove isolated daemon data");
}

#[test]
fn the_local_transport_serves_the_m6_gate_end_to_end() {
    let root = scratch_root();
    let daemon = crate::boot::boot(&root).expect("boot");

    // Keep handles the test needs before the daemon moves into the serve loop.
    let socket_path = daemon.socket_path.clone();
    let token = daemon.token.value().to_owned();
    let events: Arc<crate::wire_sink::DaemonEventSink> = daemon.services.events.clone();

    let shutdown = crate::supervise::Shutdown::new();
    let serve_shutdown = shutdown.clone();
    let server = thread::spawn(move || {
        crate::transport::local::serve(daemon, serve_shutdown).expect("serve");
    });

    let stream = connect(&socket_path);
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut writer = stream;

    // 1. Authenticate the channel with the minted token and a verified principal.
    write_frame(
        &mut writer,
        &serde_json::json!({
            "t": "auth",
            "token": token,
            "principal": { "user_id": "user-1" },
        }),
    )
    .unwrap();
    let ack = read_next(&mut reader);
    assert_eq!(ack["t"], "auth_ack");
    let connection_id = ack["connection_id"].as_str().unwrap().to_owned();
    assert!(!connection_id.is_empty());

    // 2. A representative unary operation returns a correct result over the wire.
    write_frame(
        &mut writer,
        &serde_json::json!({
            "t": "request",
            "correlation_id": "c1",
            "version": EXEC_PROTOCOL_VERSION,
            "deadline_ms": 5000,
            "idempotency_key": "k1",
            "operation": { "name": "orchestration_list_active", "payload": null },
        }),
    )
    .unwrap();
    let response = read_next(&mut reader);
    assert_eq!(response["correlation_id"], "c1");
    assert!(
        response["result"].is_array(),
        "empty store returns an array"
    );
    assert!(response.get("error").is_none());

    // 3. A protocol mismatch is refused with a typed terminal error.
    write_frame(
        &mut writer,
        &serde_json::json!({
            "t": "request",
            "correlation_id": "c2",
            "version": EXEC_PROTOCOL_VERSION - 1,
            "deadline_ms": 5000,
            "idempotency_key": "k2",
            "operation": { "name": "orchestration_list_active", "payload": null },
        }),
    )
    .unwrap();
    let refused = read_next(&mut reader);
    assert_eq!(refused["correlation_id"], "c2");
    assert_eq!(refused["error"]["code"], "unsupported_operation");

    // 4. Subscribe, then prove an owner-scoped event streams to this connection
    //    only. This is the identical sink path a real PTY uses.
    write_frame(
        &mut writer,
        &serde_json::json!({ "t": "subscribe", "subscription_id": "s1", "cursor": null }),
    )
    .unwrap();
    let subscribed = read_next(&mut reader);
    assert_eq!(subscribed["t"], "subscribed");
    assert_eq!(subscribed["delivery"], "owner_stream");

    events.publish(
        EventScope::Owner(SubscriberId::from_authorized_host_id(connection_id)),
        "pty-data-terminal-1",
        serde_json::json!("YWJj"),
    );
    let streamed = read_next(&mut reader);
    assert_eq!(streamed["t"], "event");
    assert_eq!(streamed["name"], "pty-data-terminal-1");
    assert_eq!(streamed["delivery"], "owner_stream");
    assert_eq!(streamed["payload"], "YWJj");

    // 5. Request shutdown; the serve loop drains and returns.
    shutdown.request();
    server.join().expect("server thread joins after drain");
}

#[test]
fn a_connection_without_the_token_is_refused() {
    let root = scratch_root();
    let daemon = crate::boot::boot(&root).expect("boot");
    let socket_path = daemon.socket_path.clone();

    let shutdown = crate::supervise::Shutdown::new();
    let serve_shutdown = shutdown.clone();
    let server = thread::spawn(move || {
        crate::transport::local::serve(daemon, serve_shutdown).expect("serve");
    });

    let stream = connect(&socket_path);
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut writer = stream;

    write_frame(
        &mut writer,
        &serde_json::json!({
            "t": "auth",
            "token": "wrong-token",
            "principal": { "user_id": "user-1" },
        }),
    )
    .unwrap();
    let rejected = read_next(&mut reader);
    assert_eq!(rejected["t"], "auth_rejected");
    assert_eq!(rejected["error"]["code"], "unauthorized");

    shutdown.request();
    server.join().expect("server thread joins after drain");
}

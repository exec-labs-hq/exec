//! Integration test verifying memory_overview unary routing through the daemon transport.

#[path = "support/native_account.rs"]
mod native_account;
#[path = "support/recovery_socket.rs"]
mod recovery_socket;

use std::io::BufReader;
use std::os::unix::net::UnixStream;
use std::thread;
use std::time::{Duration, Instant};

use exec_protocol::generated::UnaryOperationName;
use exec_protocol::EXEC_PROTOCOL_VERSION;
use tempfile::TempDir;

fn connect(path: &std::path::Path) -> UnixStream {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Ok(stream) = UnixStream::connect(path) {
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            stream
                .set_write_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            return stream;
        }
        assert!(Instant::now() < deadline, "socket never became connectable");
        thread::sleep(Duration::from_millis(20));
    }
}
fn write_frame<W: std::io::Write>(stream: &mut W, value: &serde_json::Value) {
    let mut bytes = serde_json::to_vec(value).expect("serialize frame");
    bytes.push(b'\n');
    stream.write_all(&bytes).expect("write frame");
    stream.flush().expect("flush frame");
}

fn read_frame(reader: &mut BufReader<UnixStream>) -> serde_json::Value {
    use std::io::BufRead;
    let mut line = String::new();
    reader.read_line(&mut line).expect("read line");
    assert!(!line.is_empty(), "stream closed prematurely");
    serde_json::from_str(&line).expect("deserialize frame")
}

#[test]
fn recovery_resolution_is_a_core_unary_operation() {
    assert!(exec_daemon::dispatch::is_supported(
        "memory_conflict_resolve"
    ));
    assert!(
        serde_json::from_value::<UnaryOperationName>(serde_json::Value::String(
            "memory_conflict_resolve".into()
        ))
        .is_ok(),
        "the native unary router must admit deliberate memory recovery"
    );
}

#[test]
fn test_memory_overview_unary_routing_end_to_end() {
    // 1. Verify Tauri router's handles_core_unary check accepts each state operation.
    for name in [
        "memory_overview",
        "memory_archive",
        "memory_restore",
        "memory_conflict_resolve",
        "memory_list",
    ] {
        assert!(
            serde_json::from_value::<UnaryOperationName>(serde_json::Value::String(name.into()))
                .is_ok(),
            "{name} must be accepted by UnaryOperationName routing"
        );
    }

    // 2. Boot real daemon on temporary isolated root
    let tmp = TempDir::new().expect("tempdir");
    let data_root = tmp.path().canonicalize().expect("resolve account root");
    native_account::initialize(&data_root, "test-user-1");
    assert!(
        std::env::var_os("EXEC_MEMORYD_BINARY").is_some(),
        "real daemon integration fixtures must isolate memory child notes and home"
    );
    let daemon = exec_daemon::boot::boot(&data_root).expect("daemon boot");
    assert!(
        data_root.join("memory/notes").is_dir(),
        "child notes must stay inside the fixture"
    );
    assert!(
        data_root.join("memory/home").is_dir(),
        "child source scanning must stay inside the fixture"
    );

    let socket_path = daemon.socket_path.clone();
    let token = daemon.token.value().to_owned();

    let shutdown = exec_daemon::supervise::Shutdown::new();
    let serve_shutdown = shutdown.clone();
    let server_handle = thread::spawn(move || {
        let _ = exec_daemon::transport::local::serve(daemon, serve_shutdown);
    });

    // A valid channel token cannot create authority for an unattested user.
    {
        let mut forged = connect(&socket_path);
        let mut reader = BufReader::new(forged.try_clone().unwrap());
        write_frame(
            &mut forged,
            &serde_json::json!({
                "t": "auth", "token": token,
                "principal": { "user_id": "unattested-user" },
            }),
        );
        let denied = read_frame(&mut reader);
        assert_eq!(denied["t"], "auth_rejected");
        assert_eq!(denied["error"]["code"], "unauthorized");
    }

    // 3. Connect client and authenticate
    let stream = connect(&socket_path);
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut writer = stream;

    write_frame(
        &mut writer,
        &serde_json::json!({
            "t": "auth",
            "token": token,
            "principal": { "user_id": "test-user-1" },
        }),
    );
    let ack = read_frame(&mut reader);
    assert_eq!(ack["t"], "auth_ack", "Channel authentication must succeed");

    // 4. Send memory_overview request through identical wire format as Tauri
    write_frame(
        &mut writer,
        &serde_json::json!({
            "t": "request",
            "correlation_id": "corr-memory-overview-1",
            "version": EXEC_PROTOCOL_VERSION,
            "deadline_ms": 5000,
            "idempotency_key": "idem-memory-overview-1",
            "operation": {
                "name": "memory_overview",
                "payload": { "project_id": null }
            },
        }),
    );

    let response = read_frame(&mut reader);
    assert_eq!(
        response["correlation_id"], "corr-memory-overview-1",
        "Correlation ID must match"
    );
    assert_eq!(response["t"], "response");
    assert!(
        response.get("error").is_none(),
        "Request must not fail with routing or transport error: {:?}",
        response.get("error")
    );
    assert!(
        response.get("result").is_some(),
        "Response must carry result payload"
    );

    // 5. State operations must traverse the same authenticated unary route.
    for (name, payload, correlation_id) in [
        ("memory_list", serde_json::json!({}), "corr-memory-list-1"),
        (
            "memory_archive",
            serde_json::json!({ "memory_id": "missing-memory" }),
            "corr-memory-archive-1",
        ),
        (
            "memory_restore",
            serde_json::json!({ "memory_id": "missing-memory" }),
            "corr-memory-restore-1",
        ),
    ] {
        write_frame(
            &mut writer,
            &serde_json::json!({
                "t": "request",
                "correlation_id": correlation_id,
                "version": EXEC_PROTOCOL_VERSION,
                "deadline_ms": 5000,
                "idempotency_key": format!("idem-{correlation_id}"),
                "operation": { "name": name, "payload": payload },
            }),
        );
        let response = read_frame(&mut reader);
        assert_eq!(response["correlation_id"], correlation_id);
        assert_eq!(response["t"], "response");
        if name == "memory_list" {
            assert!(response.get("result").is_some(), "list must return a page");
        } else {
            // A legacy mutation without a read reference must request a fresh
            // read before resolving a target, including an unknown memory ID.
            assert_eq!(response["error"]["code"], "conflict");
        }
    }

    // 6. A paged session read must decode its limit and cursor. The session does
    // not exist, so the daemon may fail the lookup but never the payload.
    write_frame(
        &mut writer,
        &serde_json::json!({
            "t": "request",
            "correlation_id": "corr-trajectory-page-1",
            "version": EXEC_PROTOCOL_VERSION,
            "deadline_ms": 5000,
            "idempotency_key": "idem-trajectory-page-1",
            "operation": {
                "name": "memory_trajectory_get",
                "payload": { "trajectory_id": "missing", "limit": 20, "cursor": "20:e20" }
            },
        }),
    );
    let response = read_frame(&mut reader);
    assert_eq!(response["correlation_id"], "corr-trajectory-page-1");
    assert_eq!(
        response["error"]["code"],
        "not_found",
        "limit and cursor must decode and reach the lookup: {:?}",
        response.get("error")
    );

    // 7. A searched, paged session list must decode every field it is sent. The
    // list is empty, but a payload the daemon cannot read would be an error.
    write_frame(
        &mut writer,
        &serde_json::json!({
            "t": "request",
            "correlation_id": "corr-trajectory-list-1",
            "version": EXEC_PROTOCOL_VERSION,
            "deadline_ms": 5000,
            "idempotency_key": "idem-trajectory-list-1",
            "operation": {
                "name": "memory_trajectory_list",
                "payload": {
                    "project_id": null, "harness_id": "codex", "query": "migration",
                    "limit": 50, "cursor": null
                }
            },
        }),
    );
    let response = read_frame(&mut reader);
    assert_eq!(response["correlation_id"], "corr-trajectory-list-1");
    assert!(
        response.get("error").is_none(),
        "query must decode: {:?}",
        response.get("error")
    );

    // 8. A fresh anchor and resolution token must reach the child and map Ack.
    let mut recovery_call = 0;
    recovery_socket::resolve_current(&data_root, |name, payload| {
        recovery_call += 1;
        let correlation = format!("recovery-{recovery_call}");
        write_frame(
            &mut writer,
            &serde_json::json!({
                "t": "request", "correlation_id": correlation,
                "version": EXEC_PROTOCOL_VERSION, "deadline_ms": 5000,
                "idempotency_key": correlation,
                "operation": { "name": name, "payload": payload },
            }),
        );
        let response = read_frame(&mut reader);
        assert_eq!(response["correlation_id"], correlation);
        response
    });

    // 9. Clean shutdown
    shutdown.request();
    drop(writer);
    drop(reader);
    let _ = server_handle.join();
}

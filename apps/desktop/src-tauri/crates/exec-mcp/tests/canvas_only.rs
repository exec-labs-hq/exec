#[path = "support/authority.rs"]
mod scope_authority;
mod support;

use serde_json::{json, Value};
use support::{no_connection, Server, Socket, Stub, TOKEN};

fn offline(output: &std::process::Output) {
    assert!(output.status.success());
    let frames: Vec<Value> = output
        .stdout
        .split(|byte| *byte == b'\n')
        .filter(|line| !line.is_empty())
        .map(|line| serde_json::from_slice(line).unwrap())
        .collect();
    assert_eq!(frames[0]["result"]["serverInfo"]["name"], "exec");
    assert_eq!(frames[1]["result"]["tools"], json!([]));
    assert_eq!(frames[2]["result"]["isError"], true);
    assert!(!String::from_utf8_lossy(&output.stderr).contains(TOKEN));
}

#[test]
fn missing_or_malformed_canvas_token_never_connects() {
    let oversized = "A".repeat(257);
    for token in [
        None,
        Some(""),
        Some("  "),
        Some("not base64url"),
        Some("a=b"),
        Some("☃"),
        Some(oversized.as_str()),
    ] {
        let socket = Socket::new();
        let output = no_connection(Stub::spawn(&socket, &["--canvas-only"], token), &socket);
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        if let Some(token) = token.filter(|token| !token.is_empty()) {
            assert!(!String::from_utf8_lossy(&output.stderr).contains(token));
        }
    }
}

/// A registered stub has no `--canvas-only` argument, so a per-run environment flag must be able to
/// restrict it. Without a valid token the flag fails closed instead of exposing the ordinary tools.
#[test]
fn the_canvas_only_environment_flag_fails_closed_without_a_valid_token() {
    for token in [None, Some(""), Some("not base64url")] {
        let socket = Socket::new();
        let stub = Stub::spawn_with_env(&socket, &[], token, &[("EXEC_MCP_CANVAS_ONLY", "1")]);
        let output = no_connection(stub, &socket);
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
    }
}

#[test]
fn the_canvas_only_environment_flag_selects_canvas_mode_for_a_valid_token() {
    let socket = Socket::new();
    let server = Server::fake(&socket, json!({"t":"welcome","v":1}));
    let output =
        Stub::spawn_with_env(&socket, &[], Some(TOKEN), &[("EXEC_MCP_CANVAS_ONLY", "1")]).finish();
    assert!(output.status.success());
    let received = server.finish();
    assert_eq!(received[0]["required_principal"], "canvas");
}

#[test]
fn unknown_or_repeated_cli_flags_fail_before_connecting() {
    for args in [
        &["--unknown"][..],
        &["--canvas-only", "--canvas-only"],
        &["--canvas-only", "extra"],
        &["--"],
        &["--canvas-only=true"],
    ] {
        let socket = Socket::new();
        let output = no_connection(Stub::spawn(&socket, args, Some(TOKEN)), &socket);
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        assert!(!String::from_utf8_lossy(&output.stderr).contains(TOKEN));
    }
}

#[test]
fn old_or_malformed_scope_acknowledgement_never_receives_mcp_bytes() {
    for welcome in [
        json!({"t":"welcome","v":1}),
        json!({"t":"welcome","v":1,"principal":"conversation"}),
        json!({"t":"welcome","v":1,"principal":null}),
        json!({"t":"welcome","v":1,"principal":true}),
    ] {
        let socket = Socket::new();
        let server = Server::fake(&socket, welcome);
        let output = Stub::spawn(&socket, &["--canvas-only"], Some(TOKEN)).finish();
        let received = server.finish();
        assert_eq!(
            received.len(),
            1,
            "MCP was forwarded before Canvas authority proof"
        );
        assert_eq!(received[0]["required_principal"], "canvas");
        assert_eq!(received[0]["token"], TOKEN);
        offline(&output);
    }
}

#[test]
fn an_unreachable_canvas_connection_offers_only_the_existing_offline_answers() {
    let socket = Socket::new();
    std::fs::remove_file(&socket.path).unwrap();
    let output = Stub::spawn(&socket, &["--canvas-only"], Some(TOKEN)).finish();
    offline(&output);
}

#[test]
fn ordinary_no_argument_mode_preserves_the_existing_hello_and_forwarding() {
    let socket = Socket::new();
    let server = Server::fake(&socket, json!({"t":"welcome","v":1}));
    let output = Stub::spawn(&socket, &[], None).finish();
    assert!(output.status.success());
    let received = server.finish();
    assert_eq!(received.len(), 4);
    assert!(received[0].get("required_principal").is_none());
    assert!(received[0].get("token").is_none());
    assert_eq!(received[1]["method"], "initialize");
    assert_eq!(received[2]["method"], "tools/list");
    assert_eq!(received[3]["method"], "tools/call");
}

#[test]
fn a_verified_conversation_capability_never_enters_canvas_mode() {
    let (hub, authority, provider) = scope_authority::gateway(true);
    let socket = Socket::new();
    let server = Server::hub(&socket, hub);
    let output = Stub::spawn(&socket, &["--canvas-only"], Some(TOKEN)).finish();
    let frames = server.finish();
    assert_eq!(frames.len(), 1, "conversation authority forwarded MCP");
    assert_eq!(frames[0]["required_principal"], "canvas");
    assert!(authority.live.load(std::sync::atomic::Ordering::Acquire));
    assert_eq!(provider.calls.load(std::sync::atomic::Ordering::Acquire), 0);
    offline(&output);
}

#[test]
fn live_canvas_authority_reaches_the_real_hub_and_is_revoked_before_reconnect() {
    let (hub, authority, provider) = scope_authority::gateway(false);
    let socket = Socket::new();
    let server = Server::hub(&socket, hub.clone());
    let mut stub = Stub::spawn(&socket, &["--canvas-only"], Some(TOKEN));
    let mut replies = std::collections::HashMap::new();
    for _ in 0..3 {
        let reply = stub.response();
        replies.insert(reply["id"].as_u64().unwrap(), reply);
    }
    assert_eq!(replies[&1]["result"]["tools"][0]["name"], "canvas_list");
    assert_eq!(
        replies[&2]["result"]["structuredContent"]["principal"],
        "canvas"
    );
    assert!(stub.finish().status.success());
    let frames = server.finish();
    assert_eq!(frames.len(), 4);
    assert!(!authority.live.load(std::sync::atomic::Ordering::Acquire));
    assert_eq!(provider.calls.load(std::sync::atomic::Ordering::Acquire), 1);
    let second = Socket::new();
    let server = Server::hub(&second, hub);
    let output = Stub::spawn(&second, &["--canvas-only"], Some(TOKEN)).finish();
    assert_eq!(
        server.finish().len(),
        1,
        "revoked Canvas authority forwarded MCP"
    );
    offline(&output);
}

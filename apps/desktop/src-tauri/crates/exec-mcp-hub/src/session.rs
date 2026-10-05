//! One agent session: handshake, then MCP until the peer leaves.

use std::io::{self, BufReader, ErrorKind, Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;

use exec_mcp_protocol::framing::{write_line, Line, LineReader};
use exec_mcp_protocol::hello::{HelloFrame, HELLO_VERSION};
use exec_mcp_protocol::jsonrpc::{self, code, Incoming, Invalid};
use exec_mcp_protocol::limits::HELLO_TIMEOUT;
use exec_mcp_protocol::tool::ErrorCode;
use exec_mcp_protocol::{version, SERVER_NAME};
use serde_json::{json, Value};

use crate::authority::CapabilityAuthority;
use crate::dispatch::Calls;
use crate::outbox::{Closer, Outbox};
use crate::provider::Principal;
use crate::Hub;

static NEXT_SESSION: AtomicU64 = AtomicU64::new(1);

/// Serve one session. See `Hub::serve`.
pub(crate) fn serve<R: Read, W: Write + Send + 'static>(
    hub: &Hub,
    reader: R,
    mut writer: W,
    close: Closer,
    principal: Principal,
    stopping: &dyn Fn() -> bool,
) -> io::Result<()> {
    let mut input = BufReader::new(reader);
    let mut lines = LineReader::default();
    let hello = match read_hello(&mut input, &mut lines, stopping) {
        Ok(h) => h,
        Err(rejection) => return reject(&mut writer, rejection),
    };
    let authority = hub.authority();
    let principal = match identify(&hello, authority.as_deref(), principal) {
        Ok(principal) => principal,
        Err(rejection) => return reject(&mut writer, rejection),
    };
    let Some(_seat) = hub.take_seat() else {
        let message = "Exec is serving too many agent sessions. Try again shortly.";
        return reject(&mut writer, (ErrorCode::Busy, message));
    };
    write_line(&mut writer, &HelloFrame::Welcome { v: HELLO_VERSION })?;

    let outbox = Outbox::start(writer, close)?;
    hub.registry.watch(&outbox);
    let session = format!("session-{}", NEXT_SESSION.fetch_add(1, Ordering::Relaxed));
    let calls = Calls::new(
        session.clone(),
        hub.registry.clone(),
        hub.gate.clone(),
        principal,
        authority,
        outbox.clone(),
    );
    let (project_id, workspace_path, harness_id) = match &hello {
        HelloFrame::Hello {
            project_id,
            workspace_path,
            harness_id,
            ..
        } => (
            project_id.as_deref(),
            workspace_path.as_deref(),
            harness_id.as_deref(),
        ),
        _ => (None, None, None),
    };
    hub.registry
        .session_started(&session, project_id, workspace_path, harness_id);
    let result = run(hub, &mut input, &mut lines, &calls, stopping);
    calls.cancel_all();
    outbox.close();
    hub.registry.session_ended(&calls.session);
    result
}

fn run(
    hub: &Hub,
    input: &mut impl io::BufRead,
    lines: &mut LineReader,
    calls: &Arc<Calls>,
    stopping: &dyn Fn() -> bool,
) -> io::Result<()> {
    while !stopping() && !calls.outbox.is_closed() {
        match lines.read(input) {
            Ok(Line::Message(bytes)) => handle(hub, calls, &bytes),
            Ok(Line::TooLarge) => {
                let message = "The message is too large.";
                calls.outbox.send(jsonrpc::failure(
                    &Value::Null,
                    code::INVALID_REQUEST,
                    message,
                ));
            }
            Ok(Line::Eof) => return Ok(()),
            Err(error) if is_poll_timeout(&error) => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

fn handle(hub: &Hub, calls: &Arc<Calls>, bytes: &[u8]) {
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return;
    }
    let outbox = &calls.outbox;
    match jsonrpc::parse(bytes) {
        Ok(Incoming::Request { id, method, params }) => match method.as_str() {
            "initialize" => {
                outbox.send(jsonrpc::success(&id, initialize_result(hub, &params)));
                outbox.mark_ready();
            }
            "ping" => {
                outbox.send(jsonrpc::success(&id, json!({})));
            }
            "tools/list" => {
                let tools = hub.registry.listing_for(&calls.principal);
                outbox.send(jsonrpc::success(&id, json!({ "tools": tools })));
            }
            "tools/call" => calls.call(id, &params),
            _ => {
                outbox.send(jsonrpc::failure(
                    &id,
                    code::METHOD_NOT_FOUND,
                    "Method not found.",
                ));
            }
        },
        Ok(Incoming::Notification { method, params }) => {
            if method == "notifications/cancelled" {
                calls.cancel(&params);
            }
        }
        // This server sends no requests, so it expects no responses.
        Ok(Incoming::Response { .. }) => {}
        Err(Invalid::NotJson) => {
            let message = "The message is not valid JSON.";
            outbox.send(jsonrpc::failure(&Value::Null, code::PARSE_ERROR, message));
        }
        Err(Invalid::NotMessage { id }) => {
            let id = id.unwrap_or(Value::Null);
            let message = "The message is not a single JSON-RPC 2.0 message.";
            outbox.send(jsonrpc::failure(&id, code::INVALID_REQUEST, message));
        }
    }
}

fn initialize_result(hub: &Hub, params: &Value) -> Value {
    let requested = params.get("protocolVersion").and_then(Value::as_str);
    let mut result = json!({
        "protocolVersion": version::negotiate(requested),
        "capabilities": { "tools": { "listChanged": true } },
        "serverInfo": { "name": SERVER_NAME, "version": env!("CARGO_PKG_VERSION") },
    });
    let instructions = hub.registry.instructions();
    if !instructions.is_empty() {
        result["instructions"] = json!(instructions.join("\n\n"));
    }
    result
}

type Rejection = (ErrorCode, &'static str);

fn read_hello(
    input: &mut impl io::BufRead,
    lines: &mut LineReader,
    stopping: &dyn Fn() -> bool,
) -> Result<HelloFrame, Rejection> {
    const MALFORMED: Rejection = (ErrorCode::InvalidArguments, "Expected a hello.");
    let started = Instant::now();
    let bytes = loop {
        if stopping() || started.elapsed() > HELLO_TIMEOUT {
            return Err((ErrorCode::Timeout, "No hello arrived in time."));
        }
        match lines.read(input) {
            Ok(Line::Message(bytes)) => break bytes,
            Ok(Line::TooLarge | Line::Eof) => return Err(MALFORMED),
            Err(error) if is_poll_timeout(&error) => {}
            Err(_) => return Err(MALFORMED),
        }
    };
    match serde_json::from_slice::<HelloFrame>(&bytes) {
        Ok(HelloFrame::Hello { v, .. }) if v != HELLO_VERSION => Err((
            ErrorCode::InvalidArguments,
            "This Exec speaks a different version. Restart the agent.",
        )),
        Ok(hello @ HelloFrame::Hello { .. }) => Ok(hello),
        _ => Err(MALFORMED),
    }
}

/// The caller's identity: the listener's, unless the hello proves a conversation.
///
/// A token this hub cannot verify is refused rather than ignored, so an agent
/// never silently falls back to fewer tools than it was started with.
fn identify(
    hello: &HelloFrame,
    authority: Option<&dyn CapabilityAuthority>,
    listener: Principal,
) -> Result<Principal, Rejection> {
    let HelloFrame::Hello {
        token: Some(token), ..
    } = hello
    else {
        return Ok(listener);
    };
    const REFUSED: Rejection = (
        ErrorCode::NotAllowed,
        "This session's access is not valid. Restart the agent from Exec.",
    );
    let scope = authority
        .and_then(|authority| authority.verify(token))
        .ok_or(REFUSED)?;
    Ok(Principal::Conversation(scope))
}

fn reject(writer: &mut impl Write, (code, message): Rejection) -> io::Result<()> {
    let rejected = HelloFrame::Rejected {
        code,
        message: message.to_owned(),
    };
    write_line(writer, &rejected)
}

fn is_poll_timeout(error: &io::Error) -> bool {
    matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut)
}

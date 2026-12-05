//! One agent session: handshake, then MCP until the peer leaves.
//!
//! Composed overlay: hub-scope-stage/after/session.rs (Hello helpers moved to
//! session_hello.rs, Welcome proof, principal-specific initialize) plus exactly
//! two admission-teardown-stage hunks (AdmissionGuard creation and the explicit
//! drop before cancel_all). The loop, routing and framing are copied unchanged.

use std::io::{self, BufReader, Read, Write};
use std::sync::Arc;

use exec_mcp_protocol::external::{APP_PROVIDER_ID, APP_READY_METHOD, RELAY_REQUEST_ID_PREFIX};
use exec_mcp_protocol::framing::{write_line, Line, LineReader};
use exec_mcp_protocol::hello::HelloFrame;
use exec_mcp_protocol::jsonrpc::{self, code, Incoming, Invalid};
use exec_mcp_protocol::tool::ErrorCode;
use serde_json::{json, Value};

use crate::admission::AdmissionGuard;
use crate::authority::CanvasSessionGuard;
use crate::dispatch::Calls;
use crate::outbox::{Closer, Outbox};
use crate::provider::Principal;
use crate::session_hello::{identify, is_poll_timeout, read_hello, reject, welcome};
use crate::session_initialize::initialize_result;
use crate::Hub;

/// Serve one session. See `Hub::serve`.
pub(crate) fn serve<R: Read, W: Write + Send + 'static>(
    hub: &Hub,
    reader: R,
    mut writer: W,
    close: Closer,
    principal: Principal,
    stopping: &dyn Fn() -> bool,
    native: Option<&dyn Fn() -> Option<Principal>>,
) -> io::Result<()> {
    let mut input = BufReader::new(reader);
    let mut lines = LineReader::default();
    let hello = match read_hello(&mut input, &mut lines, stopping) {
        Ok(h) => h,
        Err(rejection) => return reject(&mut writer, rejection),
    };
    let authority = hub.authority();
    let principal = match &hello {
        exec_mcp_protocol::hello::HelloFrame::Hello {
            token: None,
            external: None,
            required_principal: None,
            ..
        } => native.and_then(|discover| discover()).unwrap_or(principal),
        _ => principal,
    };
    let principal = match identify(&hello, authority.as_deref(), principal) {
        Ok(principal) => principal,
        Err(rejection) => return reject(&mut writer, rejection),
    };
    let _canvas_grant = CanvasSessionGuard::new(&principal, authority.as_ref());
    let _external_grant =
        crate::external::ExternalSessionGuard::new(&principal, authority.as_ref());
    let Some(_seat) = hub.take_seat() else {
        let message = "Exec is serving too many agent sessions. Try again shortly.";
        return reject(&mut writer, (ErrorCode::Busy, message));
    };
    let proof = match welcome(&principal, authority.as_deref()) {
        Ok(frame) => frame,
        Err(rejection) => return reject(&mut writer, rejection),
    };
    write_line(&mut writer, &proof)?;

    let outbox = Outbox::start(writer, close)?;
    hub.registry.watch(&outbox);
    let session = match &principal {
        Principal::ExternalClient(scope) => scope.session_id.clone(),
        // Studio can outlive the daemon. A new session must never inherit an older actor's history.
        _ => format!("session-{}", uuid::Uuid::new_v4()),
    };
    let metadata = match &principal {
        Principal::Terminal(scope) => (
            Some(scope.project_id.clone()),
            Some(scope.workspace_path.clone()),
            Some(scope.harness_id.clone()),
        ),
        Principal::ExternalClient(scope) => (
            Some(scope.project_id.clone()),
            Some(scope.workspace_path.clone()),
            None,
        ),
        Principal::Conversation(scope) => authority
            .as_ref()
            .and_then(|owner| owner.conversation_metadata(scope))
            .map(|(project, workspace)| (Some(project), Some(workspace), None))
            .unwrap_or((None, None, None)),
        _ => match &hello {
            HelloFrame::Hello {
                project_id,
                workspace_path,
                harness_id,
                ..
            } => (
                project_id.clone(),
                workspace_path.clone(),
                harness_id.clone(),
            ),
            _ => (None, None, None),
        },
    };
    let external_owner = match &principal {
        Principal::ExternalClient(scope) => Some(scope.session_id.clone()),
        Principal::Conversation(scope) => authority
            .as_ref()
            .and_then(|owner| owner.external_session_for_conversation(scope)),
        _ => None,
    };
    let calls = Calls::new(
        session.clone(),
        hub.registry.clone(),
        hub.gate.clone(),
        principal,
        authority,
        outbox.clone(),
    );
    // Teardown hunk 1: the guard exists before session_started, so every unwind
    // or early return after admission retires the exact metadata.
    let admission = AdmissionGuard::new(hub.registry.clone(), session.clone());
    hub.registry.session_started_owned(
        &session,
        metadata.0.as_deref(),
        metadata.1.as_deref(),
        metadata.2.as_deref(),
        external_owner.as_deref(),
    );
    let result = run(hub, &mut input, &mut lines, &calls, stopping);
    // Teardown hunk 2: retire admission before provider cancel callbacks run.
    drop(admission);
    calls.cancel_all();
    outbox.close();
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
        if matches!(
            calls.principal,
            Principal::ExternalClient(_) | Principal::Terminal(_)
        ) && !calls.still_authorized()
        {
            return Ok(());
        }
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
                outbox.send(jsonrpc::success(
                    &id,
                    initialize_result(hub, &params, &calls.principal),
                ));
                outbox.mark_ready();
            }
            "ping" => {
                outbox.send(jsonrpc::success(&id, json!({})));
            }
            "tools/list" => {
                let tools = hub
                    .registry
                    .listing_for(&calls.principal, hub.authority().as_deref());
                outbox.send(jsonrpc::success(&id, json!({ "tools": tools })));
            }
            "tools/call" => calls.call(id, &params),
            APP_READY_METHOD
                if matches!(
                    &calls.principal,
                    Principal::ExternalClient(scope)
                        if scope.policy.has("canvas") || scope.policy.has("video")
                ) && id
                    .as_str()
                    .is_some_and(|id| id.starts_with(RELAY_REQUEST_ID_PREFIX))
                    && calls.still_authorized() =>
            {
                let ready = hub.registry.has_provider(APP_PROVIDER_ID);
                outbox.send(jsonrpc::success(&id, json!({ "ready": ready })));
            }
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

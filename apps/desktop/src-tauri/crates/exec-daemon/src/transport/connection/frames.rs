//! Inbound frame validation for a connection-neutral daemon session.

use std::sync::mpsc::SyncSender;

use exec_domain::reliability::ServiceError;
use exec_protocol::generated::{
    StreamHello, StreamRequest, StreamServerFrame, StreamSubscribed, TerminalErrorCode,
};
use exec_protocol::{UnaryRequest, EXEC_PROTOCOL_VERSION};

use crate::services::Services;
use crate::transport::connection::model::{FrameContext, OutboundFrame};
use crate::transport::connection::outbound::send_control;
use crate::transport::stream::StreamRequests;
use crate::wire::{ClientTransportFrame, WirePrincipal};

pub(super) fn handle(
    frame: serde_json::Value,
    context: &FrameContext<'_>,
    stream_ready: bool,
    subscription: &super::SubscriptionState,
) -> std::io::Result<bool> {
    let kind = frame
        .get("t")
        .and_then(|value| value.as_str())
        .unwrap_or("");
    match kind {
        "request" => enqueue_unary(frame, context)?,
        "hello" => {
            return handle_stream_hello(
                frame,
                context.controls,
                context.connection_id,
                stream_ready,
            )
        }
        "stream_request" => enqueue_stream(frame, context, stream_ready)?,
        "subscribe"
            if matches!(
                context.access,
                crate::transport::connection::model::ConnectionAccess::Shell
            ) =>
        {
            handle_subscribe(frame, context.controls, subscription)?
        }
        "resume"
            if matches!(
                context.access,
                crate::transport::connection::model::ConnectionAccess::Shell
            ) =>
        {
            handle_resume(frame, context.controls, subscription)?
        }
        "session_update" if context.supports_native_session => {
            handle_session_update(frame, context.services, context.connection_id)
        }
        "credential_response" if context.supports_native_session => {
            handle_credential_response(frame, context.services, context.connection_id)
        }
        "shell_effect_response" if context.supports_native_session => {
            handle_shell_effect_response(frame, context.services, context.connection_id)
        }
        "tool_catalog" if context.supports_native_session => handle_tool_catalog(frame, context),
        "tool_result" if context.supports_native_session => {
            handle_tool_result(frame, context.services, context.connection_id)
        }
        "cancel" => handle_stream_cancel(frame, context.controls, context.stream_requests)?,
        other => eprintln!("[execd] ignoring unknown frame '{other}'"),
    }
    Ok(stream_ready)
}

fn enqueue_unary(frame: serde_json::Value, context: &FrameContext<'_>) -> std::io::Result<()> {
    let request: UnaryRequest = match serde_json::from_value(frame) {
        Ok(request) => request,
        Err(error) => {
            eprintln!("[execd] malformed unary request: {error}");
            return Ok(());
        }
    };
    super::requests::enqueue_unary(request, context)
}

fn handle_stream_hello(
    frame: serde_json::Value,
    controls: &SyncSender<OutboundFrame>,
    connection_id: &str,
    stream_ready: bool,
) -> std::io::Result<bool> {
    let response = match serde_json::from_value::<StreamHello>(frame) {
        Ok(hello)
            if hello.version == i64::from(EXEC_PROTOCOL_VERSION)
                && hello.connection_id == connection_id =>
        {
            serde_json::json!({
                "t": "hello_ack",
                "version": EXEC_PROTOCOL_VERSION,
                "connection_id": connection_id,
            })
        }
        Ok(hello) if hello.version != i64::from(EXEC_PROTOCOL_VERSION) => {
            hello_rejected("unsupported_version", false)
        }
        _ => hello_rejected("invalid_frame", false),
    };
    send_control(controls, &response)?;
    Ok(stream_ready || response["t"] == "hello_ack")
}

fn enqueue_stream(
    frame: serde_json::Value,
    context: &FrameContext<'_>,
    stream_ready: bool,
) -> std::io::Result<()> {
    let request_id = frame
        .get("request_id")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let request: StreamRequest = match serde_json::from_value(frame) {
        Ok(request) => request,
        Err(_) => {
            return send_control(
                context.controls,
                &stream_failure(request_id, invalid_frame()),
            )
        }
    };
    if !matches!(
        context.access,
        crate::transport::connection::model::ConnectionAccess::Shell
    ) || !stream_ready
    {
        return send_control(
            context.controls,
            &stream_failure(request.request_id, invalid_frame()),
        );
    }
    super::requests::enqueue_stream(request, context)
}

fn handle_stream_cancel(
    frame: serde_json::Value,
    controls: &SyncSender<OutboundFrame>,
    stream_requests: &StreamRequests,
) -> std::io::Result<()> {
    let request_id = frame
        .get("request_id")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default();
    if stream_requests.cancel(request_id) {
        send_control(
            controls,
            &stream_failure(
                request_id.to_owned(),
                ServiceError::new("cancelled", "The terminal request was cancelled.", false),
            ),
        )?;
    }
    Ok(())
}

pub(super) fn stream_success(request_id: String, result: serde_json::Value) -> serde_json::Value {
    serde_json::json!({
        "t": "stream_terminal",
        "request_id": request_id,
        "result": result,
    })
}

pub(super) fn stream_failure(request_id: String, error: ServiceError) -> serde_json::Value {
    serde_json::json!({
        "t": "stream_terminal",
        "request_id": request_id,
        "error": crate::protocol_io::service_error_to_terminal(&error),
    })
}

fn hello_rejected(code: &str, retryable: bool) -> serde_json::Value {
    let error = ServiceError::new(
        code,
        "This daemon speaks a different protocol version.",
        retryable,
    );
    let mut terminal = crate::protocol_io::service_error_to_terminal(&error);
    terminal.code = match code {
        "unsupported_version" => TerminalErrorCode::UnsupportedVersion,
        _ => TerminalErrorCode::InvalidFrame,
    };
    serde_json::json!({ "t": "hello_rejected", "error": terminal })
}

fn invalid_frame() -> ServiceError {
    ServiceError::new(
        "invalid_request",
        "The terminal request could not be read.",
        false,
    )
}

fn handle_session_update(frame: serde_json::Value, services: &Services, connection_id: &str) {
    if let Ok(ClientTransportFrame::SessionUpdate {
        session_epoch,
        principal,
    }) = serde_json::from_value(frame)
    {
        if !services
            .session
            .accepts_update(connection_id, session_epoch)
        {
            return;
        }
        let principal = principal.filter(valid_principal);
        let user = principal.as_ref().map(|p| p.user_id.as_str());
        if services.accounts.observe_session(user).is_err() {
            services.session.update(connection_id, session_epoch, None);
            return;
        }
        if !persist_public_user(services, principal.as_ref()) {
            return;
        }
        services.session.update(
            connection_id,
            session_epoch,
            principal.map(WirePrincipal::into_verified),
        );
    }
}

fn handle_credential_response(frame: serde_json::Value, services: &Services, connection_id: &str) {
    if let Ok(ClientTransportFrame::CredentialResponse {
        request_id,
        session_epoch,
        credential,
        unavailable_code: _,
    }) = serde_json::from_value(frame)
    {
        services
            .session
            .accept_credential(connection_id, request_id, session_epoch, credential);
    }
}

fn handle_shell_effect_response(
    frame: serde_json::Value,
    services: &Services,
    connection_id: &str,
) {
    if let Ok(ClientTransportFrame::ShellEffectResponse {
        request_id,
        session_epoch,
        result,
    }) = serde_json::from_value(frame)
    {
        services
            .session
            .accept_shell_effect(connection_id, request_id, session_epoch, result);
    }
}

fn handle_tool_catalog(frame: serde_json::Value, context: &FrameContext<'_>) {
    let Ok(ClientTransportFrame::ToolCatalog {
        tools,
        instructions,
    }) = serde_json::from_value(frame)
    else {
        eprintln!("[execd] agent tools: ignored a malformed catalog");
        return;
    };
    let channel = std::sync::Arc::new(crate::transport::connection::model::ConnectionControls {
        controls: context.controls.clone(),
        session_ends: context.session_ends.clone(),
        terminal_delivery_failed: context.terminal_delivery_failed.clone(),
    });
    context
        .services
        .app_tools
        .attach(context.connection_id, channel, tools, instructions);
}

fn handle_tool_result(frame: serde_json::Value, services: &Services, connection_id: &str) {
    if let Ok(ClientTransportFrame::ToolResult { call_id, outcome }) = serde_json::from_value(frame)
    {
        services
            .app_tools
            .settle(connection_id, &call_id, outcome.into());
    }
}

fn persist_public_user(services: &Services, principal: Option<&WirePrincipal>) -> bool {
    let Some(user) = principal.and_then(|principal| principal.user.as_ref()) else {
        return true;
    };
    services.store.upsert_user(user).is_ok()
}

fn valid_principal(principal: &WirePrincipal) -> bool {
    !principal.user_id.trim().is_empty()
        && principal.user_id.len() <= 256
        && principal
            .user
            .as_ref()
            .is_none_or(|user| user.id == principal.user_id)
        && principal
            .organization_id
            .as_ref()
            .is_none_or(|value| !value.trim().is_empty() && value.len() <= 256)
        && principal
            .organization_role
            .as_ref()
            .is_none_or(|value| !value.trim().is_empty() && value.len() <= 256)
}

fn handle_subscribe(
    frame: serde_json::Value,
    controls: &SyncSender<OutboundFrame>,
    subscription: &super::SubscriptionState,
) -> std::io::Result<()> {
    let request: exec_protocol::generated::StreamSubscribe = serde_json::from_value(frame)
        .map_err(|_| {
            std::io::Error::new(std::io::ErrorKind::InvalidData, "invalid subscription")
        })?;
    if !subscription.attach(request.subscription_id.clone()) {
        return Ok(());
    }
    let ack = StreamServerFrame {
        subtype_2: Some(StreamSubscribed {
            t: "subscribed".to_owned(),
            subscription_id: request.subscription_id,
            delivery: exec_protocol::DeliveryClass::OwnerStream,
            // Owner-stream bytes are intentionally not retained after a peer
            // disconnects. Reconnect reattaches its server-bound owner scope;
            // it must never claim a replay it cannot provide.
            resumable: false,
            snapshot_required: false,
        }),
        ..Default::default()
    };
    send_control(controls, &ack)
}

fn handle_resume(
    frame: serde_json::Value,
    controls: &SyncSender<OutboundFrame>,
    subscription: &super::SubscriptionState,
) -> std::io::Result<()> {
    let request: exec_protocol::generated::StreamResume = serde_json::from_value(frame)
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidData, "invalid resumption"))?;
    if !subscription.attach(request.subscription_id.clone()) {
        return Ok(());
    }
    // A cursor is parsed to keep framing honest. Owner-stream events have no
    // durable backing data, so a remote reconnect is an explicit reattach, not
    // a fictitious replay of terminal bytes that passed while offline.
    let ack = StreamServerFrame {
        subtype_2: Some(StreamSubscribed {
            t: "subscribed".to_owned(),
            subscription_id: request.subscription_id,
            delivery: exec_protocol::DeliveryClass::OwnerStream,
            resumable: false,
            snapshot_required: false,
        }),
        ..Default::default()
    };
    send_control(controls, &ack)
}

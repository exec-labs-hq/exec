//! Answers given while the hub cannot be reached.
//!
//! An agent starts its MCP servers when it starts, often before Exec. Failing
//! `initialize` would make the agent mark the server broken for its whole
//! session, so the stub answers it itself, lists no tools, and fails tool
//! calls with a retryable error. When the hub appears, the agent is told the
//! tool list changed.

use exec_mcp_protocol::jsonrpc::{self, code};
use exec_mcp_protocol::tool::{call_result, ErrorCode, ToolError};
use exec_mcp_protocol::{version, SERVER_NAME};
use serde_json::{json, Value};

pub(crate) fn exec_unavailable() -> ToolError {
    ToolError::new(
        ErrorCode::ExecUnavailable,
        "Exec is not running. Open Exec, then try again.",
    )
}

pub(crate) fn unverified_connection() -> ToolError {
    ToolError::new(
        ErrorCode::NotAllowed,
        "Exec could not confirm this connection. Open Exec, then try again.",
    )
}

/// Exec was asked to start for Canvas tools and had not finished when the wait ended.
pub(crate) fn exec_starting() -> ToolError {
    ToolError::new(
        ErrorCode::ProviderUnavailable,
        "Exec is starting. If it asks you to sign in, finish that first, then try again.",
    )
}

/// The reply to request `method`, given why the hub is unavailable.
pub(crate) fn answer(id: &Value, method: &str, params: &Value, why: &ToolError) -> Value {
    match method {
        "initialize" => {
            let requested = params.get("protocolVersion").and_then(Value::as_str);
            jsonrpc::success(
                id,
                json!({
                    "protocolVersion": version::negotiate(requested),
                    "capabilities": { "tools": { "listChanged": true } },
                    "serverInfo": { "name": SERVER_NAME, "version": env!("CARGO_PKG_VERSION") },
                }),
            )
        }
        "ping" => jsonrpc::success(id, json!({})),
        "tools/list" => jsonrpc::success(id, json!({ "tools": [] })),
        "tools/call" => jsonrpc::success(id, call_result(&Err(why.clone()))),
        _ => jsonrpc::failure(id, code::UNAVAILABLE, &why.message),
    }
}

/// The reply to a request the hub accepted but can no longer answer.
pub(crate) fn abandoned(id: &Value, was_tool_call: bool) -> Value {
    let why = ToolError::new(
        ErrorCode::ExecUnavailable,
        "Exec stopped before this finished. Try again.",
    );
    if was_tool_call {
        jsonrpc::success(id, call_result(&Err(why)))
    } else {
        jsonrpc::failure(id, code::UNAVAILABLE, &why.message)
    }
}

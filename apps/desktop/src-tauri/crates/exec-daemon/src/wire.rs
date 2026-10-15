//! Daemon transport messages that sit under the exec-protocol lanes.
//!
//! These frames carry channel concerns that the protocol body deliberately
//! omits: the local channel token and the verified principal. The token
//! authenticates the pipe; the principal is supplied by a trusted native
//! caller and is never taken from a protocol request body (see security in
//! the M6 work order). The exec-protocol Lane A and Lane B frames flow on the
//! same connection once this handshake succeeds.

use exec_domain::store::PublicUser;
use exec_domain::VerifiedPrincipal;
use exec_mcp_protocol::tool::{ToolDescriptor, WireOutcome};
use exec_protocol::TerminalError;
use serde::{Deserialize, Serialize};

// [S9 provider] contracts 12.1: verified agent identity carried only over the authenticated native channel.
// Root's byte-copied tool_context.rs (WireToolPrincipal, WireToolAccount, WireToolContext).
#[path = "tool_context.rs"]
mod tool_context;
pub use tool_context::{WireToolAccount, WireToolContext, WireToolPrincipal};

/// A principal descriptor as it crosses the local channel.
///
/// A trusted native client owns identity verification and sends the result.
/// A future networked transport (M9) verifies a signed capability instead of
/// trusting this shape; this local descriptor never travels off the machine.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WirePrincipal {
    pub user_id: String,
    /// Public profile fields are persisted by execd during session publication.
    /// They contain no credential material and must agree with `user_id`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<PublicUser>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub organization_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub organization_role: Option<String>,
}

impl WirePrincipal {
    /// This conversion is intentionally only available inside the daemon
    /// transport. The descriptor was admitted by the user-only channel token,
    /// and it must never be reconstructed from a webview request body.
    pub(crate) fn into_verified(self) -> VerifiedPrincipal {
        VerifiedPrincipal {
            user_id: self.user_id,
            organization_id: self.organization_id,
            organization_role: self.organization_role,
        }
    }
}

/// The first frame a client sends. It proves channel authorization before any
/// operation is dispatched.
#[derive(Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case", deny_unknown_fields)]
pub enum ClientTransportFrame {
    /// Channel authorization plus the verified principal for this connection.
    Auth {
        token: String,
        /// A signed-out shell may attach before Clerk restores a session. It
        /// can receive only signed-out failures until a later SessionUpdate.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        principal: Option<WirePrincipal>,
        #[serde(default)]
        session_epoch: u64,
    },
    /// A signed, daemon-issued worker capability. It deliberately carries no
    /// desktop channel token and no caller-chosen principal.
    DelegationAuth { capability: String },
    /// Replaces or clears the native shell's current session without placing a
    /// bearer credential in daemon state. The epoch rejects late replies from
    /// an account that has since changed or signed out.
    SessionUpdate {
        session_epoch: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        principal: Option<WirePrincipal>,
    },
    /// Reply to a daemon credential request. The bearer exists only in this
    /// user-only local frame and is discarded immediately after the cloud
    /// request completes. It is never debug-formatted, logged, or persisted.
    CredentialResponse {
        request_id: String,
        session_epoch: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        credential: Option<WireCredential>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        unavailable_code: Option<String>,
    },
    /// Completion of a desktop-only effect explicitly requested by the daemon.
    /// The renderer can never manufacture one because only the authenticated
    /// daemon connection routes this frame.
    ShellEffectResponse {
        request_id: String,
        session_epoch: u64,
        result: WireShellEffectResult,
    },
    /// The native shell's agent tools, sent once per connection. execd lists
    /// them to agents and routes their calls back here (`crate::mcp`).
    ToolCatalog {
        tools: Vec<ToolDescriptor>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        instructions: Option<String>,
    },
    /// The outcome of a `ToolCall` execd sent on this connection.
    ToolResult {
        call_id: String,
        outcome: WireOutcome,
    },
}

/// An ephemeral bearer lease issued by the trusted native shell.
#[derive(Serialize, Deserialize)]
pub struct WireCredential {
    pub bearer: String,
    pub expires_at_ms: i64,
}

/// A narrowly-scoped operating system effect which remains native-owned.
///
/// Data lookup and mutations stay in the daemon. The shell is involved only
/// where macOS owns the capability: clipboard, Trash, file choice, or opening
/// a user-visible document.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WireShellEffect {
    CopyWorkspaceEntry { path: String, is_directory: bool },
    TrashWorkspaceEntry { path: String, is_directory: bool },
    ChooseArtifactSavePath { suggested_name: String },
    OpenLocalPath { path: String },
    RevealLocalPath { path: String },
}

/// The only values a native effect handler can return to the daemon.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WireShellEffectResult {
    Completed,
    ChosenPath { path: Option<String> },
    Failed,
    Unavailable,
}

/// The server's reply to the transport handshake.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ServerTransportFrame {
    AuthAck {
        connection_id: String,
    },
    AuthRejected {
        error: TerminalError,
    },
    /// Asks the native shell to provide a fresh Clerk lease. The daemon never
    /// mints a Clerk token and remains able to run headless with a different
    /// responder in a future transport.
    CredentialRequest {
        request_id: String,
        session_epoch: u64,
        min_validity_ms: i64,
    },
    /// A request for one native-owned operating system effect.
    ShellEffectRequest {
        request_id: String,
        session_epoch: u64,
        effect: WireShellEffect,
    },
    /// One agent tool call for the native shell to run; answered by `ToolResult`.
    ToolCall {
        call_id: String,
        /// The agent session that made it; see `exec_mcp_hub::ToolCall::session`.
        session: String,
        tool: String,
        arguments: serde_json::Value,
        timeout_ms: u64,
        /// Verified call context; absent for legacy/unknown sessions (old frames still parse).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        // Boxed: the context is large and most frames in this enum are small.
        context: Option<Box<WireToolContext>>,
    },
    /// An agent session ended, so the shell may release what it kept for it.
    ToolSessionEnded {
        session: String,
    },
}

/// An owner-scoped or broadcast event as it is delivered on the wire.
///
/// Runtime events name a specific instance (`pty-data-<id>`), so the wire
/// carries the raw event name rather than the closed durable-state
/// vocabulary. `cursor` is monotonic per subscriber and drives resume.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WireEventFrame {
    pub t: &'static str,
    /// Client-chosen attachment name echoed only after a server-authorized
    /// subscription. It is never used as the owner authorization key.
    pub subscription_id: String,
    /// Monotonic within one attachment. Decimal text avoids JavaScript number
    /// precision loss while preserving ordering on the client.
    pub sequence: String,
    pub name: String,
    pub payload: serde_json::Value,
    pub cursor: String,
    pub delivery: &'static str,
}

impl WireEventFrame {
    pub fn new(
        subscription_id: String,
        sequence: u64,
        name: String,
        payload: serde_json::Value,
        cursor: u64,
        delivery: &'static str,
    ) -> Self {
        Self {
            t: "event",
            subscription_id,
            sequence: sequence.to_string(),
            name,
            payload,
            cursor: cursor.to_string(),
            delivery,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::ClientTransportFrame;

    #[test]
    fn delegation_auth_rejects_a_caller_supplied_actor() {
        let frame = serde_json::json!({
            "t": "delegation_auth",
            "capability": "delegation-capability",
            "actor": "another-worker",
        });

        assert!(serde_json::from_value::<ClientTransportFrame>(frame).is_err());
    }
}

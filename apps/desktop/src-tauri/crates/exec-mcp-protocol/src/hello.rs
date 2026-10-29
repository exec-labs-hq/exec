//! The one-line handshake between the stub and the hub, before any MCP.
//!
//! ```text
//!   stub ── {"t":"hello","v":1,"client":"exec-mcp/0.1.0"} ──▶ hub
//!   stub ◀── {"t":"welcome","v":1} ─────────────────────────── hub
//!            or {"t":"rejected","code":"busy","message":"..."} then close
//! ```
//!
//! `token` is a conversation capability from the agent's own environment
//! (`EXEC_MCP_TOKEN`). The hub verifies it, and refuses one it cannot verify
//! rather than ignore it, so an agent never quietly gets fewer tools.

use serde::{Deserialize, Serialize};
use std::fmt;

use crate::tool::ErrorCode;

pub const HELLO_VERSION: u32 = 1;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PrincipalRestriction {
    Canvas,
    External,
}

#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum HelloFrame {
    Hello {
        v: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        token: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        external: Option<crate::external::ExternalRequest>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            deserialize_with = "optional_principal"
        )]
        required_principal: Option<PrincipalRestriction>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        client: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        project_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        workspace_path: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        harness_id: Option<String>,
    },
    Welcome {
        v: u32,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            deserialize_with = "optional_principal"
        )]
        principal: Option<PrincipalRestriction>,
    },
    Rejected {
        code: ErrorCode,
        message: String,
    },
}

fn optional_principal<'de, D>(deserializer: D) -> Result<Option<PrincipalRestriction>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    PrincipalRestriction::deserialize(deserializer).map(Some)
}

impl fmt::Debug for HelloFrame {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Hello {
                v,
                token,
                required_principal,
                ..
            } => formatter
                .debug_struct("Hello")
                .field("v", v)
                .field("has_token", &token.is_some())
                .field("required_principal", required_principal)
                .finish_non_exhaustive(),
            Self::Welcome { v, principal } => formatter
                .debug_struct("Welcome")
                .field("v", v)
                .field("principal", principal)
                .finish(),
            Self::Rejected { code, .. } => formatter
                .debug_struct("Rejected")
                .field("code", code)
                .finish_non_exhaustive(),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{HelloFrame, HELLO_VERSION};

    #[test]
    fn frames_have_a_stable_shape() {
        let hello = HelloFrame::Hello {
            v: HELLO_VERSION,
            token: None,
            external: None,
            required_principal: None,
            client: Some("exec-mcp/0.1.0".into()),
            project_id: None,
            workspace_path: None,
            harness_id: None,
        };
        assert_eq!(
            serde_json::to_value(&hello).unwrap(),
            json!({"t":"hello","v":1,"client":"exec-mcp/0.1.0"})
        );
        let hello_with_proj = HelloFrame::Hello {
            v: HELLO_VERSION,
            token: None,
            external: None,
            required_principal: None,
            client: Some("exec-mcp/0.1.0".into()),
            project_id: Some("proj_123".into()),
            workspace_path: None,
            harness_id: None,
        };
        assert_eq!(
            serde_json::to_value(&hello_with_proj).unwrap(),
            json!({"t":"hello","v":1,"client":"exec-mcp/0.1.0","project_id":"proj_123"})
        );
        let hello_with_ws = HelloFrame::Hello {
            v: HELLO_VERSION,
            token: None,
            external: None,
            required_principal: None,
            client: Some("exec-mcp/0.1.0".into()),
            project_id: None,
            workspace_path: Some("/Users/test/workspace".into()),
            harness_id: Some("codex".into()),
        };
        assert_eq!(
            serde_json::to_value(&hello_with_ws).unwrap(),
            json!({"t":"hello","v":1,"client":"exec-mcp/0.1.0","workspace_path":"/Users/test/workspace","harness_id":"codex"})
        );
        let welcome: HelloFrame = serde_json::from_value(json!({"t":"welcome","v":1})).unwrap();
        assert_eq!(
            welcome,
            HelloFrame::Welcome {
                v: 1,
                principal: None
            }
        );
    }
}

#[cfg(test)]
#[path = "hello_scope_tests.rs"]
mod scope_tests;

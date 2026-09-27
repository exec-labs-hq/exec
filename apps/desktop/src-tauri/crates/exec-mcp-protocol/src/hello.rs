//! The one-line handshake between the stub and the hub, before any MCP.
//!
//! ```text
//!   stub ── {"t":"hello","v":1,"client":"exec-mcp/0.1.0"} ──▶ hub
//!   stub ◀── {"t":"welcome","v":1} ─────────────────────────── hub
//!            or {"t":"rejected","code":"busy","message":"..."} then close
//! ```
//!
//! `token` is reserved for session identity. This build sends none, and the
//! hub refuses one it cannot verify rather than ignore it.

use serde::{Deserialize, Serialize};

use crate::tool::ErrorCode;

pub const HELLO_VERSION: u32 = 1;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum HelloFrame {
    Hello {
        v: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        token: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        client: Option<String>,
    },
    Welcome {
        v: u32,
    },
    Rejected {
        code: ErrorCode,
        message: String,
    },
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
            client: Some("exec-mcp/0.1.0".into()),
        };
        assert_eq!(
            serde_json::to_value(&hello).unwrap(),
            json!({"t":"hello","v":1,"client":"exec-mcp/0.1.0"})
        );
        let welcome: HelloFrame = serde_json::from_value(json!({"t":"welcome","v":1})).unwrap();
        assert_eq!(welcome, HelloFrame::Welcome { v: 1 });
    }
}

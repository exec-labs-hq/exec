use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::limits::{DEFAULT_TIMEOUT, MAX_TIMEOUT};

const MAX_NAME_CHARS: usize = 64;
const MAX_DESCRIPTION_CHARS: usize = 4096;

/// What calling a tool can change. Agents see it as MCP tool annotations.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Effect {
    /// Reads state; changes nothing.
    Read,
    /// Changes state Exec owns.
    Write,
    /// Acts on the world outside Exec (a web page, another application).
    External,
}

/// Which verified identity a tool needs, beyond being a local process.
///
/// Internal authorization metadata: never listed to an agent, and never read
/// from a provider's wire catalog, so a catalog cannot grant itself reach.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scope {
    /// Only a conversation whose capability names a Run.
    LoopRun,
    /// Only a conversation that may take part in a swarm: message, read status,
    /// and wait. A finished worker keeps only [`ORCHESTRATION_READBACK_TOOL`].
    OrchestrationMember,
    /// Only a conversation that may also start, stop, and lease for workers.
    OrchestrationDelegate,
}

/// The one orchestration tool a finished worker's `readback` access still permits,
/// so a repeat of its own result finds its stored receipt and nothing else.
pub const ORCHESTRATION_READBACK_TOOL: &str = "orchestration_send";

/// How a call is admitted. A tool is one or the other for its whole life.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ToolClass {
    /// Runs briefly and counts against the hub's in-flight limit.
    #[default]
    Call,
    /// Blocks for a long time doing nothing, such as waiting for a message. It
    /// draws from its own pool, so agents that wait never starve ordinary tools.
    Parked,
}

impl ToolClass {
    pub fn is_call(&self) -> bool {
        *self == Self::Call
    }
}

/// One tool, as a provider declares it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolDescriptor {
    /// `<group>_<verb>`: lowercase ASCII letters, digits, and underscores.
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub description: String,
    /// A JSON Schema object describing the arguments.
    pub input_schema: Value,
    pub effect: Effect,
    /// The call's deadline; `DEFAULT_TIMEOUT` when absent, never above `MAX_TIMEOUT`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
    /// Calls of this tool the hub runs at once across all sessions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_in_flight: Option<u32>,
    /// Which pool admits a call of this tool; ordinary calls when absent.
    #[serde(default, skip_serializing_if = "ToolClass::is_call")]
    pub class: ToolClass,
    /// `None` is a tool any local agent session may call.
    #[serde(skip)]
    pub scope: Option<Scope>,
}

impl ToolDescriptor {
    /// Check the declaration before the hub will list or route it.
    pub fn validate(&self) -> Result<(), String> {
        let valid_name = !self.name.is_empty()
            && self.name.chars().count() <= MAX_NAME_CHARS
            && self
                .name
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_');
        if !valid_name {
            return Err(format!("tool name '{}' is not <group>_<verb>", self.name));
        }
        if self.description.trim().is_empty()
            || self.description.chars().count() > MAX_DESCRIPTION_CHARS
        {
            return Err(format!("tool '{}' needs a bounded description", self.name));
        }
        if self.input_schema.get("type").and_then(Value::as_str) != Some("object") {
            return Err(format!(
                "tool '{}' input schema must be an object",
                self.name
            ));
        }
        if self.max_in_flight == Some(0) {
            return Err(format!("tool '{}' must allow at least one call", self.name));
        }
        Ok(())
    }

    pub fn timeout(&self) -> Duration {
        self.timeout_ms
            .map(Duration::from_millis)
            .unwrap_or(DEFAULT_TIMEOUT)
            .min(MAX_TIMEOUT)
    }

    /// The entry an agent receives from `tools/list`.
    pub fn to_listing(&self) -> Value {
        let mut listing = json!({
            "name": self.name,
            "description": self.description,
            "inputSchema": self.input_schema,
            "annotations": {
                "readOnlyHint": self.effect == Effect::Read,
                "openWorldHint": self.effect == Effect::External,
            },
        });
        if let Some(title) = &self.title {
            listing["title"] = json!(title);
            listing["annotations"]["title"] = json!(title);
        }
        listing
    }
}

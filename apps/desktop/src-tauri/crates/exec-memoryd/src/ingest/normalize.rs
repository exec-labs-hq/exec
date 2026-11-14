//! Content normalization, revision hashing, and harness identifier validation.

use exec_memory_protocol::errors::MemoryProtocolError;
use sha2::{Digest, Sha256};

pub fn normalize_harness_id(raw: &str) -> Result<&'static str, MemoryProtocolError> {
    exec_agent_sources::normalize_harness_id(raw).ok_or_else(|| {
        MemoryProtocolError::InvalidRequest(format!("Unknown or unsupported harness: '{raw}'"))
    })
}

pub fn compute_content_hash(content: Option<&str>) -> String {
    let mut hasher = Sha256::new();
    if let Some(c) = content {
        hasher.update(c.as_bytes());
    }
    format!("{:x}", hasher.finalize())
}

#[allow(clippy::too_many_arguments)]
pub fn compute_revision_hash(
    logical_key: &str,
    sequence: i64,
    occurred_at: i64,
    event_kind: &str,
    role: Option<&str>,
    tool_name: Option<&str>,
    content_hash: &str,
    metadata_json: Option<&str>,
    outcome: Option<&str>,
    truncated: bool,
) -> String {
    let mut hasher = Sha256::new();
    for component in [
        logical_key,
        &sequence.to_string(),
        &occurred_at.to_string(),
        event_kind,
        role.unwrap_or(""),
        tool_name.unwrap_or(""),
        content_hash,
        metadata_json.unwrap_or(""),
        outcome.unwrap_or(""),
        if truncated { "1" } else { "0" },
    ] {
        hasher.update((component.len() as u64).to_le_bytes());
        hasher.update(component.as_bytes());
    }
    format!("{:x}", hasher.finalize())
}

pub fn compute_workspace_hash(workspace_root: Option<&str>) -> String {
    let mut hasher = Sha256::new();
    if let Some(ws) = workspace_root {
        hasher.update(ws.trim().as_bytes());
    } else {
        hasher.update(b"default");
    }
    format!("{:x}", hasher.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_harness() {
        assert_eq!(normalize_harness_id("antigravity").unwrap(), "antigravity");
        assert_eq!(
            normalize_harness_id("antigravity_cli").unwrap(),
            "antigravity"
        );
        assert!(normalize_harness_id("custom_agent").is_err());
        assert_eq!(normalize_harness_id("muse_code").unwrap(), "muse_code");
        assert_eq!(normalize_harness_id("omp").unwrap(), "omp");
        assert!(normalize_harness_id("command_code").is_err());
    }
}

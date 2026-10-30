//! Canonical saved-tools snapshot produced by the real native registry.

use exec_domain::harness_host::runtime::{user_mcp, HarnessSecrets};
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use std::sync::Mutex;

/// The registry's own credential-store seam, kept in memory.
#[derive(Default)]
struct Memory(Mutex<Option<String>>);
impl HarnessSecrets for Memory {
    fn harness_api_key(&self, _: &str, _: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn set_harness_api_key(&self, _: &str, _: &str, _: Option<&str>) -> Result<(), ServiceError> {
        Ok(())
    }
    fn user_mcp_config(&self, _: &str) -> Result<Option<String>, ServiceError> {
        Ok(self.0.lock().unwrap().clone())
    }
    fn set_user_mcp_config(&self, _: &str, config: &str) -> Result<(), ServiceError> {
        *self.0.lock().unwrap() = Some(config.to_owned());
        Ok(())
    }
}

pub(super) fn golden() -> Value {
    let secrets = Memory::default();
    let save = |revision: u64, body: Value| {
        let mut body = body;
        body["expected_revision"] = revision.into();
        user_mcp::upsert(
            &secrets,
            "user_e2e_1",
            serde_json::from_value(body).unwrap(),
        )
        .unwrap()
    };
    save(
        0,
        json!({"name":"docs","harness_id":"codex","enabled":true,"type":"stdio",
            "command":"npx","args":["-y","docs-mcp"],"env":{"API_KEY":"golden-secret"}}),
    );
    let snapshot = save(
        1,
        json!({"name":"search","harness_id":"claude_code","enabled":false,"type":"http",
            "url":"https://example.com/mcp","headers":{"Authorization":"golden-secret"}}),
    );
    let mut value = serde_json::to_value(snapshot).unwrap();
    // Server ids are random, and the golden pins only the wire shape.
    for (index, server) in value["servers"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .enumerate()
    {
        server["id"] = format!("user-mcp-server-{}", index + 1).into();
    }
    assert!(!value.to_string().contains("golden-secret"));
    json!({ "UserMcpServersSnapshot": value })
}

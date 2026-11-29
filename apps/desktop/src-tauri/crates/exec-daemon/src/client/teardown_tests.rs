use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use exec_mcp_protocol::tool::{ToolDescriptor, ToolOutcome};

use super::{ConnectionTeardown, ToolProvider};

#[derive(Default)]
struct RecordingProvider {
    ended: AtomicUsize,
}

impl ToolProvider for RecordingProvider {
    fn catalog(&self) -> Vec<ToolDescriptor> {
        Vec::new()
    }

    fn instructions(&self) -> Option<String> {
        None
    }

    fn call(
        &self,
        _session: &str,
        _tool: &str,
        _arguments: serde_json::Value,
        _timeout: std::time::Duration,
    ) -> ToolOutcome {
        Ok(serde_json::Value::Null.into())
    }

    fn connection_ended(&self) {
        self.ended.fetch_add(1, Ordering::AcqRel);
    }
}

#[test]
fn terminal_connection_teardown_notifies_its_provider_once() {
    let provider = Arc::new(RecordingProvider::default());
    let teardown = ConnectionTeardown::new(Some(provider.clone()));

    teardown.run();
    teardown.run();

    assert_eq!(provider.ended.load(Ordering::Acquire), 1);
}

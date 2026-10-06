//! MCP Tool Provider exposing exec-memoryd functionality to coding agents.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};

use exec_mcp_hub::{Provider, ToolCall};
use exec_mcp_protocol::tool::{Effect, ErrorCode, ToolDescriptor, ToolError, ToolOutcome};
use serde_json::json;
use tokio::runtime::Handle;

use super::client::MemoryManager;
use super::judge_exec::JudgeExecutor;

#[derive(Default)]
pub(super) struct SessionWriteState {
    successful: u32,
    reserved: u32,
}

pub struct MemoryProvider {
    pub(super) manager: MemoryManager,
    pub(super) runtime: Handle,
    pub(super) judge: Option<Arc<JudgeExecutor>>,
    pub(super) session_projects: RwLock<HashMap<String, String>>,
    pub(super) session_harnesses: RwLock<HashMap<String, String>>,
    pub(super) session_writes: Mutex<HashMap<String, SessionWriteState>>,
}

impl MemoryProvider {
    pub fn new(
        manager: MemoryManager,
        runtime: Handle,
        judge: Option<Arc<JudgeExecutor>>,
    ) -> Arc<Self> {
        Arc::new(Self {
            manager,
            runtime,
            judge,
            session_projects: RwLock::new(HashMap::new()),
            session_harnesses: RwLock::new(HashMap::new()),
            session_writes: Mutex::new(HashMap::new()),
        })
    }

    /// Bind a provider session to an authenticated launch/project context.
    pub fn set_session_project(&self, session: &str, project_id: &str) {
        if let Ok(mut map) = self.session_projects.write() {
            map.insert(session.to_string(), project_id.to_string());
        }
    }

    /// Retrieve the project bound to an active provider session, if any.
    pub fn get_session_project(&self, session: &str) -> Option<String> {
        self.session_projects
            .read()
            .ok()
            .and_then(|m| m.get(session).cloned())
    }

    pub(super) fn get_session_harness(&self, session: &str) -> Option<String> {
        self.session_harnesses
            .read()
            .ok()
            .and_then(|map| map.get(session).cloned())
    }

    /// Reserves one session slot before the memory operation starts. This makes
    /// the configured cap safe across concurrent provider calls.
    pub(super) fn reserve_session_write(&self, session: &str, cap: u32) -> bool {
        let Ok(mut writes) = self.session_writes.lock() else {
            return false;
        };
        let state = writes.entry(session.to_string()).or_default();
        if state.successful.saturating_add(state.reserved) >= cap {
            return false;
        }
        state.reserved = state.reserved.saturating_add(1);
        true
    }

    /// Releases a previously reserved slot, promoting it to a completed write
    /// only when the intake path changed memory state.
    pub(super) fn finish_session_write(&self, session: &str, successful: bool) {
        let Ok(mut writes) = self.session_writes.lock() else {
            return;
        };
        let Some(state) = writes.get_mut(session) else {
            return;
        };
        state.reserved = state.reserved.saturating_sub(1);
        if successful {
            state.successful = state.successful.saturating_add(1);
        }
    }
}

impl Provider for MemoryProvider {
    fn id(&self) -> &str {
        "memory"
    }

    fn catalog(&self) -> Vec<ToolDescriptor> {
        vec![
            ToolDescriptor {
                name: "memory_search".into(),
                title: Some("Search Memories".into()),
                description: "Search active memories. Use two or three distinctive words, such as a tool, file, or error string. Pass task for the work in progress and project only when this session is not bound to one.".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "maxLength": 2000 },
                        "task": { "type": "string", "maxLength": 2000 },
                        "project": { "type": "string", "maxLength": 200 },
                        "labels": { "type": "array", "items": { "type": "string" }, "maxItems": 4 },
                        "include_global": { "type": "boolean" },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 20 }
                    },
                    "anyOf": [{ "required": ["query"] }, { "required": ["task"] }],
                    "additionalProperties": false
                }),
                effect: Effect::Read,
                scope: None,
                timeout_ms: Some(10000),
                max_in_flight: Some(8),
            },
            ToolDescriptor {
                name: "memory_get".into(),
                title: Some("Get Memory".into()),
                description: "Retrieve an approved memory record by its ID.".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "memory_id": { "type": "string" }
                    },
                    "required": ["memory_id"]
                }),
                effect: Effect::Read,
                scope: None,
                timeout_ms: Some(5000),
                max_in_flight: Some(8),
            },
            ToolDescriptor {
                name: "memory_remember".into(),
                title: Some("Remember Memory".into()),
                description: "Save a reusable project or global memory directly.".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "title": { "type": "string", "maxLength": 80 },
                        "lines": { "type": "array", "items": { "type": "string" }, "minItems": 1, "maxItems": 12 },
                        "labels": { "type": "array", "items": { "type": "string" }, "maxItems": 4 },
                        "applies_when": { "type": "string", "maxLength": 200 },
                        "refs": { "type": "array", "items": { "type": "string" }, "maxItems": 8 },
                        "scope": { "type": "string", "enum": ["project", "global"] },
                        "decision": {
                            "type": "object",
                            "properties": {
                                "action": { "type": "string", "enum": ["skip", "append", "replace", "new"] },
                                "target_id": { "type": "string" }
                            },
                            "required": ["action"]
                        }
                    },
                    "required": ["title", "lines", "scope"],
                    "additionalProperties": false
                }),
                effect: Effect::Write,
                scope: None,
                // Alias lookup and bounded classifier steps must finish before the caller times out.
                timeout_ms: Some(60_000),
                max_in_flight: Some(4),
            },
            ToolDescriptor {
                name: "memory_feedback".into(),
                title: Some("Submit Memory Feedback".into()),
                description: "Submit helpfulness feedback on an approved memory.".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "memory_id": { "type": "string" },
                        "rating": { "type": "string", "enum": ["helpful", "unhelpful"] },
                        "note": { "type": "string" }
                    },
                    "required": ["memory_id", "rating"]
                }),
                effect: Effect::Write,
                scope: None,
                timeout_ms: Some(5000),
                max_in_flight: Some(4),
            },
            ToolDescriptor {
                name: "trajectory_outcome".into(),
                title: Some("Record Trajectory Outcome".into()),
                description: "Record the final outcome of an agent trajectory session.".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "trajectory_id": { "type": "string" },
                        "outcome": { "type": "string", "enum": ["success", "failure", "aborted"] },
                        "summary": { "type": "string" }
                    },
                    "required": ["outcome"]
                }),
                effect: Effect::Write,
                scope: None,
                timeout_ms: Some(5000),
                max_in_flight: Some(4),
            },
        ]
    }

    fn call(&self, call: ToolCall) -> ToolOutcome {
        match call.tool.as_str() {
            "memory_search" => self.handle_search(call),
            "memory_get" => self.handle_get(call),
            "memory_remember" => self.handle_remember(call),
            "memory_feedback" => self.handle_feedback(call),
            "trajectory_outcome" => self.handle_trajectory_outcome(call),
            other => Err(ToolError::new(
                ErrorCode::NotFound,
                format!("Unknown tool: {other}"),
            )),
        }
    }

    fn session_started(
        &self,
        session: &str,
        project_id: Option<&str>,
        workspace_path: Option<&str>,
        harness_id: Option<&str>,
    ) {
        let resolved = workspace_path
            .and_then(exec_memoryd::scope::resolve_memory_scope)
            .or_else(|| project_id.and_then(exec_memoryd::scope::resolve_memory_scope));
        if let Some(pid) = resolved {
            self.set_session_project(session, &pid);
            let display_name = exec_memoryd::projects::display_name_from_workspace(workspace_path);
            let manager = self.manager.clone();
            self.runtime.spawn(async move {
                let _ = manager
                    .query(exec_memory_protocol::MemoryOp::ObserveProject {
                        project_id: pid,
                        display_name,
                        legacy_scope_id: None,
                    })
                    .await;
            });
        }
        if let Some(harness_id) = harness_id.filter(|id| !id.is_empty()) {
            if let Ok(mut harnesses) = self.session_harnesses.write() {
                harnesses.insert(session.to_string(), harness_id.to_string());
            }
        }
        if let Ok(mut writes) = self.session_writes.lock() {
            writes.insert(session.to_string(), SessionWriteState::default());
        }
    }

    fn session_ended(&self, session: &str) {
        if let Ok(mut map) = self.session_projects.write() {
            map.remove(session);
        }
        if let Ok(mut harnesses) = self.session_harnesses.write() {
            harnesses.remove(session);
        }
        if let Ok(mut writes) = self.session_writes.lock() {
            writes.remove(session);
        }
    }
}

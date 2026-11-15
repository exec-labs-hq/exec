//! Stateless read-only `lesson_check` tool for `exec-ui` views and `<lesson>` blocks.
//!
//! Runs `packages/core/src/exec-ui/check.ts` inside a bounded helper process using
//! a private `0o600` temporary file so source text never enters `argv` or `ps`.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::common::bounded_command::run_bounded;
use exec_domain::harness_host::bridge::resolve_core_root;
use exec_mcp_hub::{Provider, ToolCall};
use exec_mcp_protocol::tool::{
    Effect, ErrorCode, ToolClass, ToolDescriptor, ToolError, ToolOutcome,
};
use serde_json::{json, Value};
use uuid::Uuid;

const TOOL_NAME: &str = "lesson_check";
const MAX_SOURCE_BYTES: usize = 131_072;
const CHECK_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_OUTPUT_BYTES: usize = 64 * 1024;

pub(crate) struct ExecUiProvider;

impl ExecUiProvider {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self)
    }
}

struct TempSourceFile(PathBuf);

impl TempSourceFile {
    fn write(source: &str) -> Result<Self, ToolError> {
        let path = std::env::temp_dir().join(format!("exec-ui-check-{}.txt", Uuid::new_v4()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&path).map_err(|_| {
            ToolError::new(
                ErrorCode::Internal,
                "Exec could not prepare the view check right now.",
            )
        })?;
        let guard = Self(path);
        file.write_all(source.as_bytes())
            .and_then(|()| file.flush())
            .map_err(|_| {
                ToolError::new(
                    ErrorCode::Internal,
                    "Exec could not prepare the view check right now.",
                )
            })?;
        Ok(guard)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempSourceFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn parse_source_arg(arguments: &Value) -> Result<&str, ToolError> {
    let invalid = |msg: &str| ToolError::new(ErrorCode::InvalidArguments, msg);
    let Some(object) = arguments.as_object() else {
        return Err(invalid("arguments must be an object with a source string."));
    };
    if object.keys().any(|key| key != "source") {
        return Err(invalid("lesson_check accepts only the source field."));
    }
    let Some(source) = object.get("source").and_then(Value::as_str) else {
        return Err(invalid("source must be a string."));
    };
    if source.len() > MAX_SOURCE_BYTES {
        return Err(invalid("source exceeds the 128 KiB limit."));
    }
    Ok(source)
}

fn cli_program(core_root: &Path) -> Result<(PathBuf, &'static str), ToolError> {
    if let Some(node) = std::env::var_os("EXEC_HARNESS_NODE_BINARY") {
        let node = PathBuf::from(node);
        if node.is_file() {
            return Ok((node, "dist/harness-host/mcp/checkExecUiCli.js"));
        }
        return Err(ToolError::new(
            ErrorCode::ProviderUnavailable,
            "The Exec view checker runtime is unavailable.",
        ));
    }
    Ok((
        core_root.join("node_modules/.bin/tsx"),
        "src/harness-host/mcp/checkExecUiCli.ts",
    ))
}

impl Provider for ExecUiProvider {
    fn id(&self) -> &str {
        "exec_ui"
    }

    fn catalog(&self) -> Vec<ToolDescriptor> {
        vec![ToolDescriptor {
            name: TOOL_NAME.into(),
            title: Some("Check interactive view or lesson".into()),
            description: concat!(
                "Checks an exec-ui interactive view or <lesson> block without changing anything. ",
                "Pass either raw exec-ui markup or a fenced ```exec-ui block in `source`; returns ",
                "`ok`, element/lesson/scene counts, declared state names, and any diagnostics."
            )
            .into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "source": {
                        "type": "string",
                        "maxLength": MAX_SOURCE_BYTES,
                        "description": "The exec-ui markup or fenced ```exec-ui block to check."
                    }
                },
                "required": ["source"],
                "additionalProperties": false
            }),
            effect: Effect::Read,
            timeout_ms: Some(10_000),
            max_in_flight: Some(4),
            class: ToolClass::Call,
            scope: None,
        }]
    }

    fn call(&self, call: ToolCall) -> ToolOutcome {
        if call.tool != TOOL_NAME {
            return Err(ToolError::new(ErrorCode::NotFound, "No such tool."));
        }
        let source = parse_source_arg(&call.arguments)?;
        let core_root = resolve_core_root().map_err(|_| {
            ToolError::new(
                ErrorCode::ProviderUnavailable,
                "The Exec view checker runtime is unavailable.",
            )
        })?;
        let (program, entry) = cli_program(&core_root)?;
        let temp = TempSourceFile::write(source)?;

        let mut command = Command::new(program);
        command
            .arg(entry)
            .arg("--file")
            .arg(temp.path())
            .current_dir(&core_root);

        let output = run_bounded(command, CHECK_TIMEOUT, MAX_OUTPUT_BYTES).map_err(|_| {
            ToolError::new(
                ErrorCode::Internal,
                "Exec could not run the view check right now.",
            )
        })?;
        if output.timed_out {
            return Err(ToolError::new(
                ErrorCode::Timeout,
                "Checking the view took too long.",
            ));
        }
        if !output.is_success() || output.truncated {
            return Err(ToolError::new(
                ErrorCode::ToolFailed,
                "Exec could not complete the view check.",
            ));
        }
        let parsed: Value = serde_json::from_slice(&output.stdout).map_err(|_| {
            ToolError::new(
                ErrorCode::Internal,
                "Exec received an unreadable view check response.",
            )
        })?;
        Ok(parsed.into())
    }
}

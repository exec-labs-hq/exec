//! Precision-first MCP search handler and project authorization boundary.

use std::time::Duration;

use exec_mcp_hub::ToolCall;
use exec_mcp_protocol::tool::{ErrorCode, ToolError, ToolOutcome, ToolOutput};
use exec_memory_protocol::{MemoryOp, MemoryResult, ProjectSummary};

use super::provider::MemoryProvider;

const UNKNOWN_PROJECT_SCOPE: &str = "__exec_unknown_memory_project__";
const SEARCH_MODEL_LOOKUP_TIMEOUT: Duration = Duration::from_millis(250);

impl MemoryProvider {
    pub(super) fn handle_search(&self, call: ToolCall) -> ToolOutcome {
        if call.arguments.get("project_id").is_some() {
            return Err(ToolError::new(
                ErrorCode::InvalidArguments,
                "Cross-project memory search denied",
            ));
        }
        let query = optional_text(&call.arguments, "query")?;
        let task = optional_text(&call.arguments, "task")?;
        if query.as_deref().map(str::is_empty).unwrap_or(true)
            && task.as_deref().map(str::is_empty).unwrap_or(true)
        {
            return Err(ToolError::new(
                ErrorCode::InvalidArguments,
                "Provide 'query' or 'task'",
            ));
        }
        let labels = optional_strings(&call.arguments, "labels")?;
        if labels.len() > 4 {
            return Err(ToolError::new(
                ErrorCode::InvalidArguments,
                "'labels' accepts at most four values",
            ));
        }
        let requested = optional_text(&call.arguments, "project")?;
        let bound = self.get_session_project(&call.session);
        let (project_id, project_known) = match (bound, requested.as_deref()) {
            (Some(bound), Some(requested)) => {
                let resolved = self.resolve_search_project(requested)?;
                if resolved.as_deref() != Some(bound.as_str()) {
                    return Err(ToolError::new(
                        ErrorCode::InvalidArguments,
                        "Cross-project memory search denied",
                    ));
                }
                (Some(bound), true)
            }
            (Some(bound), None) => (Some(bound), true),
            (None, Some(requested)) => match self.resolve_search_project(requested)? {
                Some(project_id) => (Some(project_id), true),
                None => (Some(UNKNOWN_PROJECT_SCOPE.to_string()), false),
            },
            (None, None) => (None, true),
        };
        let include_global = project_known
            && call
                .arguments
                .get("include_global")
                .and_then(|value| value.as_bool())
                .unwrap_or(true);
        let limit = call
            .arguments
            .get("limit")
            .and_then(|value| value.as_u64())
            .map(|limit| (limit as usize).clamp(1, 20));
        let page = self.drive_search(MemoryOp::Search {
            query: query.unwrap_or_default(),
            task,
            project_id,
            labels,
            status: None,
            include_global,
            limit,
            judge_model: self.resolved_search_judge_model(),
        })?;
        Ok(ToolOutput::from(serde_json::to_value(page).map_err(
            |error| ToolError::new(ErrorCode::ToolFailed, error.to_string()),
        )?))
    }

    fn resolve_search_project(&self, requested: &str) -> Result<Option<String>, ToolError> {
        let result = tokio::task::block_in_place(|| {
            self.runtime
                .block_on(self.manager.query(MemoryOp::ListProjects))
        })
        .map_err(|error| ToolError::new(ErrorCode::ToolFailed, error.message))?;
        let MemoryResult::Projects(projects) = result else {
            return Err(ToolError::new(ErrorCode::ToolFailed, "Unexpected result"));
        };
        resolve_project(&projects, requested)
    }

    /// A model-alias refresh is an optional prerequisite for paid reranking.
    /// Keep it shorter than a search round trip so the free BM25 path remains
    /// responsive when the gateway is slow or unavailable.
    fn resolved_search_judge_model(&self) -> Option<String> {
        let judge = self.judge.clone()?;
        tokio::task::block_in_place(|| {
            self.runtime.block_on(async move {
                tokio::time::timeout(SEARCH_MODEL_LOOKUP_TIMEOUT, judge.resolved_model())
                    .await
                    .ok()
                    .and_then(Result::ok)
            })
        })
    }
}

fn resolve_project(
    projects: &[ProjectSummary],
    requested: &str,
) -> Result<Option<String>, ToolError> {
    let matches = projects
        .iter()
        .filter(|project| {
            project.project_id == requested || project.display_name.eq_ignore_ascii_case(requested)
        })
        .map(|project| project.project_id.clone())
        .collect::<Vec<_>>();
    match matches.as_slice() {
        [] => Ok(None),
        [project_id] => Ok(Some(project_id.clone())),
        _ => Err(ToolError::new(
            ErrorCode::InvalidArguments,
            "Project name matches more than one memory project",
        )),
    }
}

fn optional_text(args: &serde_json::Value, key: &str) -> Result<Option<String>, ToolError> {
    match args.get(key) {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(value) => value.as_str().map(str::to_string).map(Some).ok_or_else(|| {
            ToolError::new(
                ErrorCode::InvalidArguments,
                format!("'{key}' must be a string"),
            )
        }),
    }
}

fn optional_strings(args: &serde_json::Value, key: &str) -> Result<Vec<String>, ToolError> {
    let Some(values) = args.get(key) else {
        return Ok(Vec::new());
    };
    let Some(values) = values.as_array() else {
        return Err(ToolError::new(
            ErrorCode::InvalidArguments,
            format!("'{key}' must be a list"),
        ));
    };
    values
        .iter()
        .map(|value| {
            value.as_str().map(str::to_string).ok_or_else(|| {
                ToolError::new(
                    ErrorCode::InvalidArguments,
                    format!("Every '{key}' item must be a string"),
                )
            })
        })
        .collect()
}

//! Authorized note reads and generated lane overview.

use exec_mcp_hub::ToolCall;
use exec_mcp_protocol::tool::{ErrorCode, ToolError, ToolOutcome, ToolOutput};
use exec_memory_protocol::{
    CheckoutContext, MemoryOp, MemoryResult, RetrievalScope, RetrieveRequest,
};
use serde_json::json;

use super::provider::MemoryProvider;
use super::provider_inputs::{invalid, optional_string, reject_unknown};

impl MemoryProvider {
    pub(super) fn handle_retrieve(&self, call: ToolCall) -> ToolOutcome {
        reject_unknown(
            &call.arguments,
            &[
                "query",
                "task",
                "scope",
                "project",
                "labels",
                "id",
                "path",
                "status",
                "updated_since",
                "sort",
                "limit",
                "cursor",
                "detail",
            ],
        )?;
        let (project_id, checkout) = self.read_selection(&call)?;
        let mut args = call.arguments.clone();
        let object = args
            .as_object_mut()
            .ok_or_else(|| invalid("Arguments must be an object"))?;
        object.remove("project");
        object.insert("project_id".into(), json!(project_id));
        let request: RetrieveRequest =
            serde_json::from_value(args).map_err(|error| invalid(error.to_string()))?;
        validate_request(&request)?;
        let result = self.note_query(MemoryOp::Retrieve { request, checkout })?;
        match result {
            MemoryResult::Retrieve(page) => output(page),
            _ => Err(ToolError::new(ErrorCode::ToolFailed, "Unexpected result")),
        }
    }

    pub(super) fn handle_overview(&self, call: ToolCall) -> ToolOutcome {
        reject_unknown(&call.arguments, &["scope", "project"])?;
        let (project_id, checkout) = self.read_selection(&call)?;
        let scope = match optional_string(&call.arguments, "scope")?.as_deref() {
            None | Some("all") => RetrievalScope::All,
            Some("personal") => RetrievalScope::Personal,
            Some("project") => RetrievalScope::Project,
            _ => return Err(invalid("'scope' must be personal, project or all")),
        };
        match self.note_query(MemoryOp::NotesOverview {
            scope,
            project_id,
            checkout,
        })? {
            MemoryResult::NotesOverview(overview) => output(json!({
                "personal_index": overview.personal_index, "project_index": overview.project_index,
                "counts": {"personal": overview.personal_counts, "project": overview.project_counts},
                "unreadable": overview.unreadable, "project_id": overview.project_id,
                "project_root": overview.project_root, "incomplete": overview.incomplete,
            })),
            _ => Err(ToolError::new(ErrorCode::ToolFailed, "Unexpected result")),
        }
    }

    fn read_selection(
        &self,
        call: &ToolCall,
    ) -> Result<(Option<String>, Option<CheckoutContext>), ToolError> {
        let requested = optional_string(&call.arguments, "project")?;
        let bound = self.get_session_project(&call.session);
        if bound.is_some() && requested.is_some() {
            return Err(invalid("Project is bound to this session; omit project and project_id. Retry memory_overview({\"scope\":\"all\"}) or memory_retrieve({\"query\":\"distinctive words\",\"scope\":\"all\"})."));
        }
        let project_id = match (bound, requested) {
            (Some(project), _) => Some(project),
            (None, Some(project)) => {
                Some(self.resolve_read_project(&project)?.ok_or_else(|| {
                    ToolError::new(ErrorCode::NotFound, "Memory project not found")
                })?)
            }
            _ => None,
        };
        let checkout = self.authorized_read_checkout(&call.session, project_id.as_deref())?;
        Ok((project_id, checkout))
    }

    pub(super) fn authorized_read_checkout(
        &self,
        session: &str,
        project_id: Option<&str>,
    ) -> Result<Option<CheckoutContext>, ToolError> {
        if let Some(bound) = self.get_session_project(session) {
            return self.get_session_checkout(session).filter(|context| context.project_id == bound)
                .map(Some).ok_or_else(|| ToolError::new(ErrorCode::NotAllowed, "This project's checkout is unavailable. Restart the agent from its checkout."));
        }
        let Some(project_id) = project_id else {
            return Ok(None);
        };
        let overview = self.note_query(MemoryOp::NotesOverview {
            scope: RetrievalScope::Project,
            project_id: Some(project_id.into()),
            checkout: None,
        })?;
        let MemoryResult::NotesOverview(overview) = overview else {
            return Err(ToolError::new(ErrorCode::ToolFailed, "Unexpected result"));
        };
        Ok(overview.project_root.map(|root_path| CheckoutContext {
            project_id: project_id.into(),
            root_path,
            session_id: Some(session.into()),
        }))
    }

    pub(super) fn note_query(&self, operation: MemoryOp) -> Result<MemoryResult, ToolError> {
        tokio::task::block_in_place(|| self.runtime.block_on(self.manager.query(operation)))
            .map_err(|error| ToolError::new(ErrorCode::ToolFailed, error.message))
    }
}

fn output(value: impl serde::Serialize) -> ToolOutcome {
    serde_json::to_value(value)
        .map(ToolOutput::from)
        .map_err(|error| ToolError::new(ErrorCode::ToolFailed, error.to_string()))
}

fn validate_request(request: &RetrieveRequest) -> Result<(), ToolError> {
    for text in [request.query.as_deref(), request.task.as_deref()]
        .into_iter()
        .flatten()
    {
        if text.len() > 2000 {
            return Err(invalid("Query or task is too long"));
        }
    }
    if request.labels.len() > 4
        || request.labels.iter().any(|label| label.len() > 32)
        || request
            .limit
            .is_some_and(|limit| !(1..=20).contains(&limit))
    {
        return Err(invalid("Use at most four labels and a limit from 1 to 20"));
    }
    if request.id.is_some() && request.path.is_some() {
        return Err(invalid("Choose id or path, not both"));
    }
    if request.id.as_ref().is_some_and(|value| value.len() > 64)
        || request.path.as_ref().is_some_and(|value| {
            value.is_empty()
                || value.len() > 255
                || value.contains(['/', '\\'])
                || value == "."
                || value == ".."
        })
        || request
            .cursor
            .as_ref()
            .is_some_and(|value| value.len() > 4096)
    {
        return Err(invalid("Memory selector is too long"));
    }
    if let Some(time) = request.updated_since.as_deref() {
        chrono::DateTime::parse_from_rfc3339(time)
            .map_err(|_| invalid("'updated_since' must be an ISO timestamp"))?;
    }
    Ok(())
}

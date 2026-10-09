//! Resolve an unbound chat's project selector before checked note retrieval.
use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use exec_memory_protocol::{MemoryOp, MemoryResult, ProjectSummary};

use super::provider::MemoryProvider;

impl MemoryProvider {
    pub(super) fn resolve_read_project(
        &self,
        requested: &str,
    ) -> Result<Option<String>, ToolError> {
        let MemoryResult::Projects(projects) = self.note_query(MemoryOp::ListProjects)? else {
            return Err(ToolError::new(ErrorCode::ToolFailed, "Unexpected result"));
        };
        resolve_project(&projects, requested)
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

use std::path::Path;

use crate::reliability::ServiceError;

use super::*;

pub fn safe_git_ref(value: &str) -> Result<&str, ServiceError> {
    if value.is_empty() || value.starts_with('-') || value.chars().any(char::is_whitespace) {
        return Err(ServiceError::new(
            "invalid_input",
            "The base branch is invalid.",
            false,
        ));
    }
    Ok(value)
}

pub fn safe_branch_name(value: &str) -> Result<&str, ServiceError> {
    if value.len() > 512
        || value.contains("..")
        || value.ends_with('.')
        || !value.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '/' | '_' | '-' | '.')
        })
    {
        return Err(ServiceError::new(
            "invalid_input",
            "The default branch is invalid.",
            false,
        ));
    }
    safe_git_ref(value)
}

pub fn safe_relative_path(path: &str) -> Result<&Path, ServiceError> {
    let relative = Path::new(path);
    if !relative.is_absolute()
        && relative
            .components()
            .all(|component| matches!(component, std::path::Component::Normal(_)))
    {
        Ok(relative)
    } else {
        Err(ServiceError::new(
            "invalid_input",
            "The repository-relative path is invalid.",
            false,
        ))
    }
}

/// Observe whether the exact confirmed plan bytes exist in the current commit
/// and the already-fetched remote default branch. This inspects Git objects
/// only. It never reads working-tree status and never mutates refs or history.
pub async fn observe_plan_git_propagation(
    root: &Path,
    confirmed_plan_path: &Path,
    working_plan_relative_path: &Path,
    default_branch: &str,
) -> Result<PlanGitPropagationObservation, ServiceError> {
    let default_branch = safe_branch_name(default_branch)?;
    let relative =
        safe_relative_path(working_plan_relative_path.to_str().ok_or_else(|| {
            ServiceError::new("invalid_input", "The plan path is invalid.", false)
        })?)?;
    let confirmed_blob = git_output(
        root,
        vec![
            "hash-object".into(),
            "--".into(),
            confirmed_plan_path.as_os_str().to_owned(),
        ],
    )
    .await
    .map_err(|failure| failure.error)?
    .trim()
    .to_string();
    let observed_head_commit = rev_parse_optional(root, "HEAD".to_string()).await?;
    let relative = relative.to_string_lossy();
    let head_blob = rev_parse_optional(root, format!("HEAD:{relative}")).await?;
    let remote_blob =
        rev_parse_optional(root, format!("origin/{default_branch}:{relative}")).await?;
    let committed_here = head_blob.as_deref() == Some(confirmed_blob.as_str());
    let shared = remote_blob.as_deref() == Some(confirmed_blob.as_str());
    let state = if shared {
        PlanGitPropagationState::Shared
    } else if committed_here {
        PlanGitPropagationState::CommittedNotShared
    } else {
        PlanGitPropagationState::NotCommitted
    };
    Ok(PlanGitPropagationObservation {
        confirmed_blob,
        observed_head_commit,
        committed_here,
        shared,
        state,
    })
}

pub async fn file_at_spec(root: &Path, spec: String) -> Result<Option<String>, ServiceError> {
    match git_output(root, vec!["show".into(), spec.into()]).await {
        Ok(content) => Ok(Some(content)),
        Err(failure) if missing_object(&failure) => Ok(None),
        Err(failure) => Err(failure.error),
    }
}

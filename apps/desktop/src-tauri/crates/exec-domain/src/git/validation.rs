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

pub async fn file_at_spec(root: &Path, spec: String) -> Result<Option<String>, ServiceError> {
    match git_output(root, vec!["show".into(), spec.into()]).await {
        Ok(content) => Ok(Some(content)),
        Err(failure) if missing_object(&failure) => Ok(None),
        Err(failure) => Err(*failure.error),
    }
}

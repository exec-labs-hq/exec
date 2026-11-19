use serde_json::Value;
use url::Url;

use super::super::identity::ProviderRepository;
use super::support::malformed;
use crate::reliability::ServiceError;

fn mismatch() -> ServiceError {
    ServiceError::new("provider_repository_mismatch","GitLab returned data for a different repository. Refresh and check the repository connection.",false)
}

fn url(raw: &str, repo: &ProviderRepository) -> Result<(Url, Url), ServiceError> {
    let actual = Url::parse(raw).map_err(|_| mismatch())?;
    let expected = Url::parse(&repo.web_base).map_err(|_| mismatch())?;
    if actual.scheme() != "https"
        || actual.origin() != expected.origin()
        || !actual.username().is_empty()
        || actual.password().is_some()
        || actual.query().is_some()
        || actual.fragment().is_some()
    {
        return Err(mismatch());
    }
    Ok((actual, expected))
}

pub(super) fn project(project: &Value, repo: &ProviderRepository) -> Result<(), ServiceError> {
    let path = project["path_with_namespace"]
        .as_str()
        .ok_or_else(malformed)?;
    if !path.eq_ignore_ascii_case(&format!("{}/{}", repo.owner, repo.repository)) {
        return Err(mismatch());
    }
    let (actual, expected) = url(project["web_url"].as_str().ok_or_else(malformed)?, repo)?;
    if !actual
        .path()
        .trim_end_matches('/')
        .eq_ignore_ascii_case(expected.path().trim_end_matches('/'))
    {
        return Err(mismatch());
    }
    Ok(())
}

pub(super) fn mr(mr: &Value, repo: &ProviderRepository, number: u64) -> Result<(), ServiceError> {
    if mr["iid"].as_u64() != Some(number) {
        return Err(malformed());
    }
    let (actual, expected) = url(mr["web_url"].as_str().ok_or_else(malformed)?, repo)?;
    let path = format!(
        "{}/-/merge_requests/{number}",
        expected.path().trim_end_matches('/')
    );
    if !actual
        .path()
        .trim_end_matches('/')
        .eq_ignore_ascii_case(&path)
    {
        return Err(mismatch());
    }
    Ok(())
}

pub(super) fn target(mr: &Value, project: &Value) -> Result<(), ServiceError> {
    let id = project["id"]
        .as_u64()
        .filter(|id| *id > 0)
        .ok_or_else(malformed)?;
    if mr["target_project_id"].as_u64() != Some(id) || mr["project_id"].as_u64() != Some(id) {
        return Err(mismatch());
    }
    Ok(())
}

pub(super) fn pipeline(
    pipeline: &Value,
    mr: &Value,
    repo: &ProviderRepository,
) -> Result<(), ServiceError> {
    let Some(raw) = pipeline["web_url"].as_str().filter(|raw| !raw.is_empty()) else {
        return Ok(());
    };
    let id = pipeline["id"]
        .as_u64()
        .filter(|id| *id > 0)
        .ok_or_else(malformed)?;
    let (actual, expected) = url(raw, repo)?;
    let suffix = format!("/-/pipelines/{id}");
    let target_path = format!("{}{suffix}", expected.path().trim_end_matches('/'));
    if actual.path().eq_ignore_ascii_case(&target_path) {
        if pipeline["project_id"]
            .as_u64()
            .is_some_and(|id| Some(id) != mr["target_project_id"].as_u64())
        {
            return Err(mismatch());
        }
        return Ok(());
    }
    // A manually selected target-project MR may run its pipeline in its source fork.
    let source = mr["source_project_id"].as_u64().filter(|id| *id > 0);
    if source == mr["target_project_id"].as_u64()
        || source.is_none()
        || pipeline["project_id"].as_u64() != source
    {
        return Err(mismatch());
    }
    let project_path = actual.path().strip_suffix(&suffix).ok_or_else(mismatch)?;
    let parts: Vec<_> = project_path.trim_start_matches('/').split('/').collect();
    if parts.len() < 2
        || parts
            .iter()
            .any(|part| part.is_empty() || matches!(*part, "." | ".." | "-"))
    {
        return Err(mismatch());
    }
    Ok(())
}

use super::{
    advanced::PullRequestAdvancedAction,
    checks::PullRequestCheckLogRequest,
    files::PullRequestFileRequest,
    provider_context::Context,
    providers::{self, identity::Provider},
    types::{PullRequestAction, PullRequestPageRequest},
};
use crate::reliability::ServiceError;
use serde_json::Value;
use std::path::Path;

pub async fn snapshot(root: &Path, number: Option<u64>) -> Result<Value, ServiceError> {
    if let Some(number) = number {
        super::repository::number(number)?;
    }
    let mut context = Context::new(root, None).await?;
    let mut value = if let Some(identity) = context.github.take() {
        serde_json::to_value(super::read::snapshot(root, number, identity, &context.budget).await?)
            .map_err(|_| ServiceError::internal())?
    } else {
        providers::snapshot(context.client()?, &context.repo, &context.branch, number).await?
    };
    providers::decorate(&context.repo, &mut value);
    Ok(value)
}

pub async fn page(
    root: &Path,
    request: &PullRequestPageRequest,
    repository_key: &str,
) -> Result<Value, ServiceError> {
    let context = Context::new(root, Some(repository_key)).await?;
    if context.repo.provider == Provider::Github {
        super::read::page(root, request, &context.label(), &context.budget).await
    } else {
        providers::page(context.client()?, &context.repo, request).await
    }
}
pub async fn file_patch(
    root: &Path,
    request: &PullRequestFileRequest,
    repository_key: &str,
) -> Result<Value, ServiceError> {
    let context = Context::new(root, Some(repository_key)).await?;
    if context.repo.provider == Provider::Github {
        super::files::file_patch(root, request, &context.label(), &context.budget).await
    } else {
        providers::file_patch(context.client()?, &context.repo, request).await
    }
}
pub async fn check_log(
    root: &Path,
    request: &PullRequestCheckLogRequest,
    repository_key: &str,
) -> Result<Value, ServiceError> {
    let context = Context::new(root, Some(repository_key)).await?;
    if context.repo.provider == Provider::Github {
        super::checks::check_log(root, request, &context.label(), &context.budget).await
    } else {
        providers::check_log(context.client()?, &context.repo, request).await
    }
}

enum Write {
    Core(PullRequestAction),
    Advanced(PullRequestAdvancedAction),
}
pub async fn action(
    root: &Path,
    request: &PullRequestAction,
    repository_key: &str,
) -> Result<Value, ServiceError> {
    write(root, Write::Core(request.clone()), repository_key).await
}
pub async fn advanced_action(
    root: &Path,
    request: &PullRequestAdvancedAction,
    repository_key: &str,
) -> Result<Value, ServiceError> {
    super::advanced::validate_request(request)?;
    write(root, Write::Advanced(request.clone()), repository_key).await
}
async fn write(root: &Path, request: Write, key: &str) -> Result<Value, ServiceError> {
    let context = Context::new(root, Some(key)).await?;
    let guard = super::actions::mutation_lock(&format!(
        "{}|{}|{}",
        context.repo.provider.name(),
        context.repo.host,
        context.label()
    ))?;
    let root = root.to_owned();
    tokio::spawn(async move {
        let _guard = guard;
        match request {
            Write::Core(request) => {
                context.validate_create(&root, &request).await?;
                if let Some(identity) = &context.github {
                    super::actions::perform(
                        &root,
                        &identity.base,
                        &request,
                        &context.budget,
                        &identity.head,
                    )
                    .await
                } else {
                    providers::action(context.client()?, &context.repo, &context.branch, &request)
                        .await
                }
            }
            Write::Advanced(request) => {
                if context.repo.provider == Provider::Github {
                    super::advanced::execute(&root, &context.label(), &request, &context.budget)
                        .await
                } else {
                    providers::advanced_action(context.client()?, &context.repo, &request).await
                }
            }
        }
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

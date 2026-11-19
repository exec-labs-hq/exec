mod auth;
pub(super) mod azure;
pub(super) mod bitbucket;
pub(super) mod client;
pub(super) mod gitea;
pub(super) mod gitlab;
mod http_errors;
pub(super) mod identity;
mod lookup_support;

use identity::ProviderRepository;
use serde_json::{json, Value};

pub(super) fn metadata_capabilities() -> Value {
    json!({"comments":false,"threads":false,"reviews":false,"checks":false,"files":false,
        "edit":false,"lifecycle":false,"merge":false,"draft":true,"advanced":false,
        "approve":false,"requestChanges":false,"inlineComment":false,"resolveThread":false,
        "reviewers":false,"autoMerge":false,"reactions":false,"fileViewed":false,
        "rerunChecks":false,"checkLogs":false})
}

pub(super) fn snapshot_value(
    repo: &ProviderRepository,
    default_branch: String,
    pr: Option<Value>,
    capabilities: Value,
) -> Value {
    let mut value = json!({"repository":repo.repository_label(),"provider":repo.provider,
        "webBase":repo.web_base,"defaultBranch":default_branch,"pullRequest":pr,"capabilities":capabilities});
    decorate(repo, &mut value);
    value
}

pub(super) fn decorate(repo: &ProviderRepository, value: &mut Value) {
    let repository = value["repository"].as_str().unwrap_or("");
    let key = format!("{}|{}|{}", repo.provider.name(), repo.web_base, repository);
    value["provider"] = json!(repo.provider);
    value["webBase"] = json!(repo.web_base);
    value["repositoryKey"] = json!(key);
    if value.get("capabilities").is_none() {
        value["capabilities"] = github_capabilities();
    }
    let capabilities = value["capabilities"].clone();
    if let Some(pr) = value.get_mut("pullRequest").filter(|p| !p.is_null()) {
        pr["repositoryKey"] = json!(key);
        pr["capabilities"] = capabilities;
        pr["provider"] = json!(repo.provider);
        pr["webBase"] = json!(repo.web_base);
    }
}

fn github_capabilities() -> Value {
    let mut caps = metadata_capabilities();
    for value in caps
        .as_object_mut()
        .expect("capabilities object")
        .values_mut()
    {
        *value = Value::Bool(true);
    }
    caps
}

pub(super) fn unsupported() -> crate::reliability::ServiceError {
    crate::reliability::ServiceError::new("provider_unsupported_action", "This action is not available for this hosting provider. Open the pull request on its website to continue.",false)
}

pub(super) async fn snapshot(
    client: &client::Client,
    repo: &ProviderRepository,
    branch: &str,
    number: Option<u64>,
) -> Result<Value, crate::reliability::ServiceError> {
    use identity::Provider::*;
    match repo.provider {
        Bitbucket => bitbucket::snapshot(client, repo, branch, number).await,
        AzureDevops => azure::snapshot(client, repo, branch, number).await,
        Gitea => gitea::snapshot(client, repo, number, branch).await,
        Gitlab => gitlab::snapshot(client, repo, branch, number).await,
        Github => Err(unsupported()),
    }
}

pub(super) async fn action(
    client: &client::Client,
    repo: &ProviderRepository,
    branch: &str,
    action: &super::types::PullRequestAction,
) -> Result<Value, crate::reliability::ServiceError> {
    use identity::Provider::*;
    if repo.provider == Gitlab {
        return gitlab::action(client, repo, branch, action).await;
    }
    let super::types::PullRequestAction::Create {
        title,
        body,
        base,
        draft,
        head_oid,
    } = action
    else {
        return Err(unsupported());
    };
    match repo.provider {
        Bitbucket => {
            bitbucket::create(client, repo, title, body, base, *draft, branch, head_oid).await
        }
        AzureDevops => {
            azure::create(client, repo, title, body, base, *draft, branch, head_oid).await
        }
        Gitea => gitea::create(client, repo, action, branch).await,
        _ => Err(unsupported()),
    }
}

pub(super) async fn page(
    client: &client::Client,
    repo: &ProviderRepository,
    request: &super::types::PullRequestPageRequest,
) -> Result<Value, crate::reliability::ServiceError> {
    if repo.provider != identity::Provider::Gitlab {
        return Err(unsupported());
    }
    gitlab::page(client, repo, request).await
}
pub(super) async fn file_patch(
    client: &client::Client,
    repo: &ProviderRepository,
    request: &super::files::PullRequestFileRequest,
) -> Result<Value, crate::reliability::ServiceError> {
    if repo.provider != identity::Provider::Gitlab {
        return Err(unsupported());
    }
    gitlab::file_patch(client, repo, request).await
}
pub(super) async fn advanced_action(
    client: &client::Client,
    repo: &ProviderRepository,
    request: &super::advanced::PullRequestAdvancedAction,
) -> Result<Value, crate::reliability::ServiceError> {
    if repo.provider != identity::Provider::Gitlab {
        return Err(unsupported());
    }
    gitlab::advanced_action(client, repo, request).await
}
pub(super) async fn check_log(
    client: &client::Client,
    repo: &ProviderRepository,
    request: &super::checks::PullRequestCheckLogRequest,
) -> Result<Value, crate::reliability::ServiceError> {
    if repo.provider != identity::Provider::Gitlab {
        return Err(unsupported());
    }
    gitlab::check_log(client, repo, request).await
}

#[cfg(test)]
mod client_tests;
#[cfg(test)]
mod gitea_tests;
#[cfg(test)]
mod identity_tests;
#[cfg(test)]
mod provider_creation_tests;
#[cfg(test)]
mod provider_lookup_tests;

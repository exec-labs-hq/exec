use super::{
    process::{invalid, Budget},
    providers::{
        client::Client,
        identity::{self, Provider, ProviderRepository},
    },
};
use crate::reliability::ServiceError;
use std::path::Path;

pub(super) struct Context {
    pub repo: ProviderRepository,
    pub github: Option<super::identity::RepositoryIdentity>,
    pub client: Option<Client>,
    pub branch: String,
    pub budget: Budget,
}
impl Context {
    pub async fn new(root: &Path, expected: Option<&str>) -> Result<Self, ServiceError> {
        let budget = Budget::new();
        let mut repo = identity::resolve(root, &budget).await?;
        // GitLab, Bitbucket, Azure DevOps and Gitea: we will introduce in future.
        if repo.provider != Provider::Github {
            return Err(ServiceError::new(
                "provider_not_enabled",
                "Pull requests are currently available for GitHub.com. Other providers will be introduced in a future update. Local Git remains available.",
                false,
            ));
        }
        let github = if repo.provider == Provider::Github {
            let identity = super::identity::resolve(root, &budget).await?;
            repo = identity::parse_remote(&format!("https://github.com/{}", identity.head), None)?;
            Some(identity)
        } else {
            None
        };
        let label = github
            .as_ref()
            .map(|g| g.base.clone())
            .unwrap_or_else(|| repo.repository_label());
        require_key(expected, &repo, &label)?;
        let branch = branch(root, &budget).await?;
        let client = if repo.provider == Provider::Github {
            None
        } else {
            Some(Client::for_repository(root, &repo, budget.clone()).await?)
        };
        Ok(Self {
            repo,
            github,
            client,
            branch,
            budget,
        })
    }
    pub fn label(&self) -> String {
        self.github
            .as_ref()
            .map(|g| g.base.clone())
            .unwrap_or_else(|| self.repo.repository_label())
    }
    pub fn client(&self) -> Result<&Client, ServiceError> {
        self.client.as_ref().ok_or_else(invalid)
    }
    pub async fn validate_create(
        &self,
        root: &Path,
        request: &super::types::PullRequestAction,
    ) -> Result<(), ServiceError> {
        if let super::types::PullRequestAction::Create { head_oid, .. } = request {
            super::repository::oid(head_oid)?;
            if self.branch.is_empty() {
                return Err(invalid());
            }
            let output = super::super::git_spec(
                root,
                vec!["rev-parse".into(), "HEAD".into()],
                None,
                self.budget.policy()?,
                256,
            )
            .await
            .map_err(|_| invalid())?;
            if output.stdout_truncated
                || output.stdout.trim() != head_oid
                || branch(root, &self.budget).await? != self.branch
            {
                return Err(ServiceError::new(
                    "provider_stale_head",
                    "The branch changed. Refresh before creating its pull request.",
                    false,
                ));
            }
        }
        Ok(())
    }
}

pub(super) fn require_key(
    expected: Option<&str>,
    repo: &ProviderRepository,
    label: &str,
) -> Result<(), ServiceError> {
    if let Some(expected) = expected {
        let actual = format!("{}|{}|{}", repo.provider.name(), repo.web_base, label);
        if expected.is_empty() || expected.len() > 4096 || expected != actual {
            return Err(ServiceError::new(
                "provider_repository_changed",
                "The hosting repository changed. Refresh before continuing.",
                false,
            ));
        }
    }
    Ok(())
}

async fn branch(root: &Path, budget: &Budget) -> Result<String, ServiceError> {
    match super::super::git_spec(
        root,
        vec![
            "symbolic-ref".into(),
            "--quiet".into(),
            "--short".into(),
            "HEAD".into(),
        ],
        None,
        budget.policy()?,
        4096,
    )
    .await
    {
        Ok(output) if !output.stdout_truncated => Ok(output.stdout.trim().to_owned()),
        Err(failure)
            if failure
                .output
                .as_ref()
                .is_some_and(|o| o.exit_code == Some(1)) =>
        {
            Ok(String::new())
        }
        _ => Err(invalid()),
    }
}

#[cfg(test)]
#[path = "provider_context_tests.rs"]
mod tests;

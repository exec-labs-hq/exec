use super::{
    super::process::Budget,
    identity::{Provider, ProviderRepository},
};
use crate::{
    operation::process::{self, ProcessSpec},
    reliability::ServiceError,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION};
use std::path::Path;

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}
fn safe(value: String) -> Result<String, ServiceError> {
    if value.trim().is_empty() || value.len() > 8192 || value.chars().any(char::is_control) {
        return Err(auth_required());
    }
    Ok(value)
}
pub(super) fn auth_required() -> ServiceError {
    ServiceError::new(
        "provider_auth_required",
        "Connect an account for this Git hosting provider, then refresh pull requests.",
        false,
    )
}
fn bound_host(actual: &str, variable: &str, default: &str) -> Result<(), ServiceError> {
    let configured = env(variable).unwrap_or_else(|| default.to_owned());
    require_host(actual, &configured)
}
fn require_host(actual: &str, configured: &str) -> Result<(), ServiceError> {
    let configured = configured
        .trim_start_matches("https://")
        .trim_end_matches('/');
    if !configured.eq_ignore_ascii_case(actual) {
        return Err(ServiceError::new("provider_host_mismatch","The connected account belongs to a different Git hosting server. Check the remote and account settings.",false));
    }
    Ok(())
}

pub(super) async fn headers(
    root: &Path,
    repo: &ProviderRepository,
    budget: &Budget,
) -> Result<HeaderMap, ServiceError> {
    let mut headers = HeaderMap::new();
    let authorization = match repo.provider {
        Provider::Github => None,
        Provider::Bitbucket => {
            if let Some(token) = env("BITBUCKET_ACCESS_TOKEN") {
                Some(format!("Bearer {}", safe(token)?))
            } else if let (Some(user), Some(token)) =
                (env("BITBUCKET_USERNAME"), env("BITBUCKET_API_TOKEN"))
            {
                Some(format!(
                    "Basic {}",
                    STANDARD.encode(format!("{}:{}", safe(user)?, safe(token)?))
                ))
            } else {
                None
            }
        }
        Provider::AzureDevops => env("AZURE_DEVOPS_EXT_PAT")
            .or_else(|| env("AZURE_DEVOPS_TOKEN"))
            .map(|token| {
                safe(token).map(|token| format!("Basic {}", STANDARD.encode(format!(":{token}"))))
            })
            .transpose()?,
        Provider::Gitea => {
            if let Some(token) = env("GITEA_TOKEN") {
                bound_host(&repo.host, "GITEA_HOST", "gitea.com")?;
                Some(format!("token {}", safe(token)?))
            } else {
                None
            }
        }
        Provider::Gitlab => {
            if let Some(token) = env("GITLAB_TOKEN").or_else(|| env("GLAB_TOKEN")) {
                bound_host(&repo.host, "GITLAB_HOST", "gitlab.com")?;
                headers.insert(
                    "PRIVATE-TOKEN",
                    HeaderValue::from_str(&safe(token)?).map_err(|_| auth_required())?,
                );
                None
            } else {
                // glab's credential store is explicitly keyed to this server.
                let output = process::run(
                    ProcessSpec::new("glab", budget.policy()?)
                        .args(["auth", "token", "--hostname", &repo.host])
                        .cwd(root)
                        .output_limit_bytes(8192),
                    None,
                )
                .await;
                if let Ok(output) = output {
                    if !output.stdout_truncated && !output.stdout.trim().is_empty() {
                        headers.insert(
                            "PRIVATE-TOKEN",
                            HeaderValue::from_str(&safe(output.stdout.trim().to_owned())?)
                                .map_err(|_| auth_required())?,
                        );
                    }
                }
                None
            }
        }
    };
    if let Some(value) = authorization {
        headers.insert(
            AUTHORIZATION,
            HeaderValue::from_str(&value).map_err(|_| auth_required())?,
        );
    }
    for value in headers.values_mut() {
        value.set_sensitive(true);
    }
    Ok(headers)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn credentials_never_follow_repository_hints_to_a_different_server() {
        assert!(require_host("git.example.test:443", "https://git.example.test:443/").is_ok());
        for configured in [
            "other.example.test",
            "git.example.test.evil.test",
            "http://git.example.test",
            "user@git.example.test",
        ] {
            assert!(require_host("git.example.test", configured).is_err());
        }
        assert!(safe("token\nheader: value".into()).is_err());
        assert!(safe(" ".into()).is_err());
        assert!(safe("x".repeat(8193)).is_err());
    }
}

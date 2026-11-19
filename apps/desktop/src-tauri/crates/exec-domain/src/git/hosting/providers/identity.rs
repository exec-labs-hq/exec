use super::super::process::{invalid, Budget};
use crate::reliability::ServiceError;
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::git::hosting) enum Provider {
    Github,
    Gitlab,
    Bitbucket,
    AzureDevops,
    Gitea,
}
impl Provider {
    pub fn name(self) -> &'static str {
        match self {
            Self::Github => "github",
            Self::Gitlab => "gitlab",
            Self::Bitbucket => "bitbucket",
            Self::AzureDevops => "azureDevops",
            Self::Gitea => "gitea",
        }
    }
}

#[derive(Debug, Clone)]
pub(in crate::git::hosting) struct ProviderRepository {
    pub provider: Provider,
    pub host: String,
    pub owner: String,
    pub repository: String,
    pub project: Option<String>,
    pub organization: Option<String>,
    pub api_base: String,
    pub web_base: String,
}
impl ProviderRepository {
    pub fn repository_label(&self) -> String {
        if let Some(project) = &self.project {
            format!("{}/{}/{}", self.owner, project, self.repository)
        } else {
            format!("{}/{}", self.owner, self.repository)
        }
    }
}

pub(in crate::git::hosting) fn encode(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes())
        .collect::<String>()
        .replace('+', "%20")
}
pub(in crate::git::hosting) fn query(endpoint: &str, params: &[(&str, String)]) -> String {
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    for (key, value) in params {
        serializer.append_pair(key, value);
    }
    format!("{endpoint}?{}", serializer.finish())
}
fn segment(value: &str) -> Result<String, ServiceError> {
    let value = value.replace('+', "%2B");
    let input = format!("v={value}");
    let decoded = url::form_urlencoded::parse(input.as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .ok_or_else(invalid)?;
    if decoded.is_empty()
        || decoded.len() > 256
        || matches!(decoded.as_str(), "." | "..")
        || decoded
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | '?' | '#' | '%'))
    {
        return Err(invalid());
    }
    Ok(decoded)
}

pub(in crate::git::hosting) fn parse_remote(
    remote: &str,
    hint: Option<&str>,
) -> Result<ProviderRepository, ServiceError> {
    let remote = remote.trim();
    let (host, port, path) = if !remote.contains("://") {
        let (authority, path) = remote.split_once(':').ok_or_else(unsupported_remote)?;
        let host = authority.rsplit('@').next().ok_or_else(invalid)?;
        (host.to_ascii_lowercase(), None, path.to_owned())
    } else {
        let url = url::Url::parse(remote).map_err(|_| unsupported_remote())?;
        if !matches!(url.scheme(), "https" | "ssh")
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(unsupported_remote());
        }
        let port = if url.scheme() == "https" {
            url.port()
        } else {
            None
        };
        (
            url.host_str().ok_or_else(invalid)?.to_ascii_lowercase(),
            port,
            url.path().trim_start_matches('/').to_owned(),
        )
    };
    if host.is_empty() || host.contains(['/', '\\', ':']) || host.chars().any(char::is_whitespace) {
        return Err(invalid());
    }
    let authority = port
        .map(|p| format!("{host}:{p}"))
        .unwrap_or_else(|| host.clone());
    let mut parts = path
        .trim_end_matches('/')
        .split('/')
        .map(segment)
        .collect::<Result<Vec<_>, _>>()?;
    if let Some(last) = parts.last_mut() {
        if let Some(name) = last.strip_suffix(".git") {
            *last = name.into();
        }
    }
    if parts.iter().any(|p| p.is_empty()) {
        return Err(invalid());
    }
    let provider = match host.as_str() {
        "github.com" => Provider::Github,
        "gitlab.com" => Provider::Gitlab,
        "bitbucket.org" => Provider::Bitbucket,
        "dev.azure.com" | "ssh.dev.azure.com" => Provider::AzureDevops,
        "gitea.com" | "codeberg.org" => Provider::Gitea,
        _ if host.ends_with(".visualstudio.com") => Provider::AzureDevops,
        _ => match hint {
            Some("gitlab") => Provider::Gitlab,
            Some("gitea") => Provider::Gitea,
            _ => return Err(unsupported_remote()),
        },
    };
    if port.is_some() && !matches!(provider, Provider::Gitlab | Provider::Gitea) {
        return Err(unsupported_remote());
    }
    let (owner, repository, project, organization, web_base, api_base) =
        if provider == Provider::AzureDevops {
            let (org, project, name) =
                if host == "ssh.dev.azure.com" && parts.len() == 4 && parts[0] == "v3" {
                    (parts[1].clone(), parts[2].clone(), parts[3].clone())
                } else if host == "dev.azure.com" && parts.len() == 4 && parts[2] == "_git" {
                    (parts[0].clone(), parts[1].clone(), parts[3].clone())
                } else if let Some(org) = host
                    .strip_suffix(".visualstudio.com")
                    .filter(|_| parts.len() == 3 && parts[1] == "_git")
                {
                    (org.to_owned(), parts[0].clone(), parts[2].clone())
                } else {
                    return Err(unsupported_remote());
                };
            let web = format!(
                "https://dev.azure.com/{}/{}/_git/{}",
                encode(&org),
                encode(&project),
                encode(&name)
            );
            let api = format!(
                "https://dev.azure.com/{}/{}/_apis/git/repositories/{}/",
                encode(&org),
                encode(&project),
                encode(&name)
            );
            (org.clone(), name, Some(project), Some(org), web, api)
        } else {
            if parts.len() < 2 || (provider != Provider::Gitlab && parts.len() != 2) {
                return Err(unsupported_remote());
            }
            let repository = parts.pop().ok_or_else(invalid)?;
            let owner = parts.join("/");
            let web = format!(
                "https://{authority}/{}/{}",
                parts
                    .iter()
                    .map(|p| encode(p))
                    .collect::<Vec<_>>()
                    .join("/"),
                encode(&repository)
            );
            let api = match provider {
                Provider::Github => format!(
                    "https://api.github.com/repos/{}/{}/",
                    encode(&owner),
                    encode(&repository)
                ),
                Provider::Gitlab => format!(
                    "https://{authority}/api/v4/projects/{}/",
                    encode(&format!("{owner}/{repository}"))
                ),
                Provider::Bitbucket => format!(
                    "https://api.bitbucket.org/2.0/repositories/{}/{}/",
                    encode(&owner),
                    encode(&repository)
                ),
                Provider::Gitea => format!(
                    "https://{authority}/api/v1/repos/{}/{}/",
                    encode(&owner),
                    encode(&repository)
                ),
                Provider::AzureDevops => unreachable!(),
            };
            (owner, repository, None, None, web, api)
        };
    Ok(ProviderRepository {
        provider,
        host: authority,
        owner,
        repository,
        project,
        organization,
        api_base,
        web_base,
    })
}

pub(in crate::git::hosting) async fn resolve(
    root: &Path,
    budget: &Budget,
) -> Result<ProviderRepository, ServiceError> {
    let remote = super::super::super::git_spec(
        root,
        vec!["remote".into(), "get-url".into(), "origin".into()],
        None,
        budget.policy()?,
        4096,
    )
    .await
    .map_err(|failure| {
        if failure.kind == crate::operation::process::ProcessFailureKind::Exit {
            unsupported_remote()
        } else {
            *failure.error
        }
    })?;
    if remote.stdout_truncated {
        return Err(unsupported_remote());
    }
    let hint = super::super::super::git_spec(
        root,
        vec![
            "config".into(),
            "--get".into(),
            "exec.hostingProvider".into(),
        ],
        None,
        budget.policy()?,
        128,
    )
    .await
    .ok()
    .filter(|r| !r.stdout_truncated)
    .map(|r| r.stdout.trim().to_ascii_lowercase());
    parse_remote(&remote.stdout, hint.as_deref())
}

fn unsupported_remote() -> ServiceError {
    ServiceError::new(
        "provider_remote_required",
        "Connect a GitHub.com remote to use pull requests. Local Git remains available.",
        false,
    )
}

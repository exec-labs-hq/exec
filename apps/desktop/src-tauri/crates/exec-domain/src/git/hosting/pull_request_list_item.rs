use super::super::{
    process::invalid,
    providers::identity::{Provider, ProviderRepository},
};
use crate::reliability::ServiceError;
use serde_json::{json, Value};

pub(super) fn item(repo: &ProviderRepository, raw: &Value) -> Result<Value, ServiceError> {
    let number = raw[match repo.provider {
        Provider::Gitlab => "iid",
        Provider::Bitbucket => "id",
        Provider::AzureDevops => "pullRequestId",
        _ => "number",
    }]
    .as_u64()
    .ok_or_else(invalid)?;
    super::super::repository::number(number)?;
    let title = text(raw, "title")?;
    let (state, draft, head, base, url, suffix) = match repo.provider {
        Provider::Github => (
            text(raw, "state")?,
            raw["isDraft"].as_bool().ok_or_else(invalid)?,
            text(raw, "headRefName")?,
            text(raw, "baseRefName")?,
            Some(text(raw, "url")?),
            "pull",
        ),
        Provider::Gitlab => (
            text(raw, "state")?,
            raw["draft"]
                .as_bool()
                .or_else(|| raw["work_in_progress"].as_bool())
                .unwrap_or(false),
            text(raw, "source_branch")?,
            text(raw, "target_branch")?,
            Some(text(raw, "web_url")?),
            "-/merge_requests",
        ),
        Provider::Bitbucket => {
            require_name(
                raw.pointer("/destination/repository/full_name"),
                &format!("{}/{}", repo.owner, repo.repository),
            )?;
            (
                text(raw, "state")?,
                raw["draft"].as_bool().unwrap_or(false),
                text(&raw["source"]["branch"], "name")?,
                text(&raw["destination"]["branch"], "name")?,
                Some(text(&raw["links"]["html"], "href")?),
                "pull-requests",
            )
        }
        Provider::AzureDevops => {
            let repository = &raw["repository"];
            if !same(&repository["name"], &repo.repository)
                && !same(&repository["id"], &repo.repository)
            {
                return Err(invalid());
            }
            let project = repo.project.as_ref().ok_or_else(invalid)?;
            if !same(&repository["project"]["name"], project)
                && !same(&repository["project"]["id"], project)
            {
                return Err(invalid());
            }
            (
                text(raw, "status")?,
                raw["isDraft"].as_bool().ok_or_else(invalid)?,
                text(raw, "sourceRefName")?
                    .strip_prefix("refs/heads/")
                    .ok_or_else(invalid)?,
                text(raw, "targetRefName")?
                    .strip_prefix("refs/heads/")
                    .ok_or_else(invalid)?,
                None,
                "pullrequest",
            )
        }
        Provider::Gitea => {
            require_name(
                raw.pointer("/base/repo/full_name"),
                &format!("{}/{}", repo.owner, repo.repository),
            )?;
            (
                text(raw, "state")?,
                raw["draft"].as_bool().unwrap_or(false),
                text(&raw["head"], "ref")?,
                text(&raw["base"], "ref")?,
                Some(text(raw, "html_url")?),
                "pulls",
            )
        }
    };
    let open = match repo.provider {
        Provider::Github | Provider::Bitbucket => "OPEN",
        Provider::Gitlab => "opened",
        Provider::AzureDevops => "active",
        Provider::Gitea => "open",
    };
    if state != open || head.is_empty() || base.is_empty() {
        return Err(invalid());
    }
    let expected = url::Url::parse(&format!(
        "{}/{suffix}/{number}",
        repo.web_base.trim_end_matches('/')
    ))
    .map_err(|_| invalid())?;
    safe_url(&expected)?;
    if let Some(raw) = url {
        let actual = url::Url::parse(raw).map_err(|_| invalid())?;
        safe_url(&actual)?;
        if actual.origin() != expected.origin()
            || !actual
                .path()
                .trim_end_matches('/')
                .eq_ignore_ascii_case(expected.path())
        {
            return Err(invalid());
        }
    }
    Ok(
        json!({"number":number,"title":title,"state":"OPEN","isDraft":draft,"headRefName":head,"baseRefName":base,"url":expected.as_str()}),
    )
}

fn safe_url(url: &url::Url) -> Result<(), ServiceError> {
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid());
    }
    Ok(())
}
pub(super) fn text<'a>(raw: &'a Value, key: &str) -> Result<&'a str, ServiceError> {
    raw[key]
        .as_str()
        .filter(|value| !value.is_empty() && value.len() <= 4_096)
        .ok_or_else(invalid)
}
fn same(raw: &Value, expected: &str) -> bool {
    raw.as_str()
        .is_some_and(|value| value.eq_ignore_ascii_case(expected))
}
fn require_name(raw: Option<&Value>, expected: &str) -> Result<(), ServiceError> {
    if raw.is_some_and(|value| same(value, expected)) {
        Ok(())
    } else {
        Err(invalid())
    }
}

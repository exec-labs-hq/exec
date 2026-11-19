use std::{collections::HashSet, path::Path};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::{
    process::invalid,
    provider_context::Context,
    providers::{
        client::Client,
        identity::{self, Provider, ProviderRepository},
    },
};
use crate::reliability::ServiceError;

#[path = "pull_request_list_item.rs"]
mod normalization;
use normalization::{item, text};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PullRequestListRequest {
    pub cursor: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    key: String,
    page: u16,
    offset: u32,
    after: Option<String>,
    last: Option<String>,
}

impl Cursor {
    fn read(value: Option<&str>, key: &str) -> Result<Self, ServiceError> {
        if key.is_empty() || key.len() > 4_096 {
            return Err(invalid());
        }
        let Some(value) = value else {
            return Ok(Self {
                key: key.into(),
                page: 1,
                offset: 0,
                after: None,
                last: None,
            });
        };
        if value.len() > 16_384 {
            return Err(invalid());
        }
        let cursor: Self =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(value).map_err(|_| invalid())?)
                .map_err(|_| invalid())?;
        if cursor.key != key
            || !(1..=1_000).contains(&cursor.page)
            || cursor.offset > 30_000
            || cursor.after.as_ref().is_some_and(|value| {
                value.is_empty() || value.len() > 2_048 || value.chars().any(char::is_control)
            })
            || cursor.last.as_ref().is_some_and(|value| {
                value.len() != 64 || !value.bytes().all(|b| b.is_ascii_hexdigit())
            })
        {
            return Err(invalid());
        }
        Ok(cursor)
    }
    fn encode(&self) -> Result<String, ServiceError> {
        Ok(URL_SAFE_NO_PAD.encode(serde_json::to_vec(self).map_err(|_| invalid())?))
    }
}

pub async fn list(
    root: &Path,
    request: &PullRequestListRequest,
    repository_key: &str,
) -> Result<Value, ServiceError> {
    let cursor = Cursor::read(request.cursor.as_deref(), repository_key)?;
    let context = Context::new(root, Some(repository_key)).await?;
    if context.repo.provider == Provider::Github {
        if (cursor.page == 1) != cursor.after.is_none() {
            return Err(invalid());
        }
        let label = context.label();
        let (owner, name) = label.split_once('/').ok_or_else(invalid)?;
        let query = "query($owner:String!,$name:String!,$after:String){repository(owner:$owner,name:$name){nameWithOwner pullRequests(first:30,after:$after,states:[OPEN],orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title state isDraft headRefName baseRefName url}pageInfo{hasNextPage endCursor}}}}";
        let data = super::query::graphql(
            root,
            query.into(),
            json!({"owner":owner,"name":name,"after":cursor.after}),
            &context.budget,
        )
        .await?;
        if !data
            .pointer("/repository/nameWithOwner")
            .and_then(Value::as_str)
            .is_some_and(|name| name.eq_ignore_ascii_case(&label))
        {
            return Err(invalid());
        }
        let repo = identity::parse_remote(&format!("https://github.com/{label}"), None)?;
        page(&repo, &data["repository"]["pullRequests"], cursor)
    } else {
        rest_page(context.client()?, &context.repo, cursor).await
    }
}

async fn rest_page(
    client: &Client,
    repo: &ProviderRepository,
    cursor: Cursor,
) -> Result<Value, ServiceError> {
    if cursor.after.is_some() {
        return Err(invalid());
    }
    let raw = client
        .request("GET", &endpoint(repo.provider, &cursor)?, None)
        .await?;
    page(repo, &raw, cursor)
}

fn endpoint(provider: Provider, cursor: &Cursor) -> Result<String, ServiceError> {
    let page = cursor.page.to_string();
    let params = match provider {
        Provider::Gitlab => vec![
            ("state", "opened".into()),
            ("scope", "all".into()),
            ("per_page", "30".into()),
            ("page", page),
            ("order_by", "updated_at".into()),
            ("sort", "desc".into()),
        ],
        Provider::Bitbucket => vec![
            ("state", "OPEN".into()),
            ("pagelen", "30".into()),
            ("page", page),
            ("sort", "-updated_on".into()),
        ],
        Provider::AzureDevops => vec![
            ("searchCriteria.status", "active".into()),
            ("$top", "30".into()),
            ("$skip", cursor.offset.to_string()),
            ("api-version", "7.1".into()),
        ],
        Provider::Gitea => vec![
            ("state", "open".into()),
            ("limit", "30".into()),
            ("page", page),
            ("sort", "recentupdate".into()),
        ],
        Provider::Github => return Err(invalid()),
    };
    Ok(identity::query(
        match provider {
            Provider::Gitlab => "merge_requests",
            Provider::Gitea => "pulls",
            _ => "pullrequests",
        },
        &params,
    ))
}

fn page(repo: &ProviderRepository, raw: &Value, mut cursor: Cursor) -> Result<Value, ServiceError> {
    let rows = match repo.provider {
        Provider::Github => &raw["nodes"],
        Provider::Bitbucket => &raw["values"],
        Provider::AzureDevops => &raw["value"],
        _ => raw,
    }
    .as_array()
    .ok_or_else(invalid)?;
    if rows.len() > 30 {
        return Err(invalid());
    }
    let items = rows
        .iter()
        .map(|raw| item(repo, raw))
        .collect::<Result<Vec<_>, _>>()?;
    let mut ids = items
        .iter()
        .map(|item| item["number"].as_u64().ok_or_else(invalid))
        .collect::<Result<Vec<_>, _>>()?;
    if ids.iter().copied().collect::<HashSet<_>>().len() != ids.len() {
        return Err(invalid());
    }
    ids.sort_unstable();
    let hash = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&ids).map_err(|_| invalid())?)
    );
    if !items.is_empty() && cursor.last.as_ref() == Some(&hash) {
        return Err(invalid());
    }
    let more = match repo.provider {
        Provider::Github => {
            let more = raw
                .pointer("/pageInfo/hasNextPage")
                .and_then(Value::as_bool)
                .ok_or_else(invalid)?;
            if more {
                let next = text(&raw["pageInfo"], "endCursor")?;
                if next.len() > 2_048 || cursor.after.as_deref() == Some(next) {
                    return Err(invalid());
                }
                cursor.after = Some(next.into());
            }
            more
        }
        Provider::Bitbucket => {
            if raw["page"]
                .as_u64()
                .is_some_and(|page| page != u64::from(cursor.page))
            {
                return Err(invalid());
            }
            if let Some(next) = raw["next"].as_str() {
                let next = url::Url::parse(next).map_err(|_| invalid())?;
                let base = url::Url::parse(&repo.api_base).map_err(|_| invalid())?;
                let page = next
                    .query_pairs()
                    .find(|(key, _)| key == "page")
                    .and_then(|(_, value)| value.parse::<u16>().ok());
                if next.origin() != base.origin()
                    || next.path() != format!("{}pullrequests", base.path())
                    || !next.username().is_empty()
                    || next.password().is_some()
                    || next.fragment().is_some()
                    || page != Some(cursor.page + 1)
                {
                    return Err(invalid());
                }
                true
            } else {
                false
            }
        }
        // Headers are not part of the native JSON client. Continue until an
        // empty page so a provider-side page-size cap cannot hide open PRs.
        _ => !items.is_empty(),
    };
    if more && items.is_empty() {
        return Err(invalid());
    }
    let next = if more {
        if cursor.page >= 1_000 {
            return Err(ServiceError::new("provider_list_limit","This repository has too many open pull requests to list. Open its hosting website to continue.",false));
        }
        cursor.page += 1;
        cursor.offset += rows.len() as u32;
        cursor.last = Some(hash);
        Some(cursor.encode()?)
    } else {
        None
    };
    Ok(json!({"items":items,"pageInfo":{"hasNextPage":more,"endCursor":next}}))
}

#[cfg(test)]
#[path = "list_tests.rs"]
mod tests;

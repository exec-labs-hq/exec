use super::super::client::Client;
use super::{normalize, support::*};
use crate::reliability::ServiceError;
use serde_json::{json, Value};

pub(super) async fn update(
    client: &Client,
    number: u64,
    _mr: &Value,
    add: &[String],
    remove: &[String],
) -> Result<Value, ServiceError> {
    let all: Vec<_> = add.iter().chain(remove).collect();
    if all.is_empty()
        || all.len() > 15
        || all.iter().any(|user| {
            user.is_empty()
                || user.len() > 255
                || !user
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
    {
        return Err(invalid());
    }
    if add
        .iter()
        .any(|user| remove.iter().any(|other| other.eq_ignore_ascii_case(user)))
    {
        return Err(invalid());
    }
    let mut changes = Vec::new();
    for (users, adding) in [(remove, false), (add, true)] {
        for username in users {
            changes.push((user_id(client, username).await?, adding));
        }
    }
    let current = super::support::mr(client, number).await?;
    let mut ids = array(&current["reviewers"])?
        .iter()
        .map(|user| {
            user["id"]
                .as_u64()
                .filter(|id| *id > 0)
                .ok_or_else(malformed)
        })
        .collect::<Result<Vec<_>, _>>()?;
    for (id, adding) in changes {
        if adding {
            if !ids.contains(&id) {
                ids.push(id);
            }
        } else {
            ids.retain(|existing| *existing != id);
        }
    }
    client
        .request(
            "PUT",
            &format!("merge_requests/{number}"),
            Some(json!({"reviewer_ids":ids})),
        )
        .await
}

async fn user_id(client: &Client, username: &str) -> Result<u64, ServiceError> {
    for page in 1..=20 {
        let response = client
            .request(
                "GET",
                &format!(
                    "users?search={}&per_page=100&page={page}",
                    segment(username)
                ),
                None,
            )
            .await?;
        let rows = array(&response)?;
        let exact: Vec<_> = rows
            .iter()
            .filter(|user| normalize::text(user, "username").eq_ignore_ascii_case(username))
            .collect();
        if exact.len() > 1 {
            return Err(malformed());
        }
        if let Some(user) = exact.first() {
            return user["id"]
                .as_u64()
                .filter(|id| *id > 0)
                .ok_or_else(malformed);
        }
        if rows.len() < 100 {
            break;
        }
    }
    Err(ServiceError::new(
        "provider_reviewer_missing",
        "Choose a GitLab reviewer who has access to this project.",
        false,
    ))
}

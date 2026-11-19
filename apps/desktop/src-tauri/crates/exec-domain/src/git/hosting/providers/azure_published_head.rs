//! Stats - Get accepts an exact branch name, unlike Refs - List's prefix filter.
//! learn.microsoft.com/rest/api/azure/devops/git/stats/get?view=azure-devops-rest-7.1
use serde_json::Value;

use super::super::{
    client::Client,
    identity::query,
    lookup_support::{invalid, publish_required},
};
use crate::reliability::ServiceError;

pub(super) async fn ensure(client: &Client, head: &str, oid: &str) -> Result<(), ServiceError> {
    let endpoint = query(
        "stats/branches",
        &[("name", head.to_owned()), ("api-version", "7.1".into())],
    );
    let published = client
        .request("GET", &endpoint, None)
        .await
        .map_err(|error| {
            if error.code == "provider_not_found" {
                publish_required()
            } else {
                error
            }
        })?;
    super::validate_published(&published, head, oid)
}

pub(super) fn validate(raw: &Value, head: &str, oid: &str) -> Result<(), ServiceError> {
    let branch = raw["name"].as_str().ok_or_else(invalid)?;
    let published = raw
        .pointer("/commit/commitId")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    if branch != head || published != oid {
        return Err(publish_required());
    }
    Ok(())
}

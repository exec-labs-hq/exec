use exec_domain::cloud_api::organizations::validation::{
    bounded, invalid_request, organization_id, page_query, user_id,
};
use exec_domain::cloud_api::Request;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::super::support::decode;
use super::{send_value, Services};

pub(super) fn list(
    services: &Services,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: ListArgs = decode(payload)?;
    let org = organization_id(&args.organization_id)?;
    let query = page_query(args.cursor, args.limit)?;
    send_value(
        services,
        Request::get(&["v1", "organizations", org, "members"]).with_query(&query),
    )
}

pub(super) fn update(
    services: &Services,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: UpdateArgs = decode(payload)?;
    let org = organization_id(&args.organization_id)?;
    let member = user_id(&args.user_id)?;
    let key = bounded(&args.idempotency_key, 128)?;
    if !matches!(args.role.as_str(), "org:admin" | "org:member") {
        return Err(invalid_request());
    }
    send_value(
        services,
        Request::patch(
            &["v1", "organizations", org, "members", member],
            serde_json::json!({ "role": args.role, "idempotency_key": key }),
        )?,
    )
}

pub(super) fn remove(
    services: &Services,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: RemoveArgs = decode(payload)?;
    let org = organization_id(&args.organization_id)?;
    let member = user_id(&args.user_id)?;
    let key = bounded(&args.idempotency_key, 128)?.to_owned();
    let query = [("idempotency_key", key)];
    send_value(
        services,
        Request::delete(&["v1", "organizations", org, "members", member]).with_query(&query),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ListArgs {
    organization_id: String,
    cursor: Option<String>,
    limit: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct UpdateArgs {
    organization_id: String,
    user_id: String,
    role: String,
    idempotency_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RemoveArgs {
    organization_id: String,
    user_id: String,
    idempotency_key: String,
}

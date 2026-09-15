use exec_domain::cloud_api::organizations::validation::{
    bounded, invalid_request, organization_id, page_query, MAX_INVITATION_ID_BYTES, MAX_INVITEES,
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
    let mut query = page_query(args.cursor, args.limit)?;
    if let Some(status) = args.status {
        if !matches!(
            status.as_str(),
            "pending" | "accepted" | "revoked" | "expired"
        ) {
            return Err(invalid_request());
        }
        query.push(("status", status));
    }
    send_value(
        services,
        Request::get(&["v1", "organizations", org, "invitations"]).with_query(&query),
    )
}

pub(super) fn invite(
    services: &Services,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: InviteArgs = decode(payload)?;
    let org = organization_id(&args.organization_id)?;
    let key = bounded(&args.idempotency_key, 128)?;
    if args.emails.is_empty()
        || args.emails.len() > MAX_INVITEES
        || !matches!(args.role.as_str(), "org:admin" | "org:member")
    {
        return Err(invalid_request());
    }
    send_value(
        services,
        Request::post(
            &["v1", "organizations", org, "invitations"],
            serde_json::json!({ "emails": args.emails, "role": args.role, "idempotency_key": key }),
        )?,
    )
}

pub(super) fn revoke(
    services: &Services,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: RevokeArgs = decode(payload)?;
    let org = organization_id(&args.organization_id)?;
    let invitation = bounded(&args.invitation_id, MAX_INVITATION_ID_BYTES)?;
    let key = bounded(&args.idempotency_key, 128)?;
    send_value(
        services,
        Request::post(
            &[
                "v1",
                "organizations",
                org,
                "invitations",
                invitation,
                "revoke",
            ],
            serde_json::json!({ "idempotency_key": key }),
        )?,
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ListArgs {
    organization_id: String,
    status: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct InviteArgs {
    organization_id: String,
    emails: Vec<String>,
    role: String,
    idempotency_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RevokeArgs {
    organization_id: String,
    invitation_id: String,
    idempotency_key: String,
}

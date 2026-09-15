//! Organization API request validation and forwarding.

#[path = "organizations/invitations.rs"]
mod invitations;
#[path = "organizations/members.rs"]
mod members;

use exec_domain::cloud_api::organizations::validation::{
    bounded, invalid_request, organization_id, MAX_NAME_BYTES,
};
use exec_domain::cloud_api::{send, Request};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "organization_bootstrap"
            | "organization_list"
            | "organization_create"
            | "organization_get"
            | "organization_update"
            | "organization_archive"
            | "organization_domains_list"
            | "organization_invitations_list"
            | "organization_invite"
            | "organization_invitation_revoke"
            | "organization_members_list"
            | "organization_member_update"
            | "organization_member_remove"
            | "organization_mutation_get"
            | "organization_usage_get"
    )
}

pub(super) fn dispatch(
    services: &Services,
    _context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "organization_bootstrap" => to_json(&send_value(
            services,
            Request::get(&["v1", "organizations", "bootstrap"]),
        )?),
        "organization_list" => send_value(services, Request::get(&["v1", "organizations"])),
        "organization_create" => create(services, decode(payload)?),
        "organization_get" => get(services, decode(payload)?),
        "organization_update" => update(services, decode(payload)?),
        "organization_archive" => archive(services, decode(payload)?),
        "organization_domains_list" => domains(services, decode(payload)?),
        "organization_invitations_list" => invitations::list(services, payload),
        "organization_invite" => invitations::invite(services, payload),
        "organization_invitation_revoke" => invitations::revoke(services, payload),
        "organization_members_list" => members::list(services, payload),
        "organization_member_update" => members::update(services, payload),
        "organization_member_remove" => members::remove(services, payload),
        "organization_mutation_get" => mutation(services, decode(payload)?),
        "organization_usage_get" => usage(services, decode(payload)?),
        other => Err(unsupported(other)),
    }
}

fn create(services: &Services, args: CreateArgs) -> Result<serde_json::Value, ServiceError> {
    let name = bounded(&args.name, MAX_NAME_BYTES)?;
    let key = bounded(&args.idempotency_key, 128)?;
    send_value(
        services,
        Request::post(
            &["v1", "organizations"],
            serde_json::json!({ "name": name, "idempotency_key": key }),
        )?,
    )
}

fn get(services: &Services, args: OrganizationArgs) -> Result<serde_json::Value, ServiceError> {
    let org = organization_id(&args.organization_id)?;
    send_value(services, Request::get(&["v1", "organizations", org]))
}

fn update(services: &Services, args: UpdateArgs) -> Result<serde_json::Value, ServiceError> {
    let org = organization_id(&args.organization_id)?;
    let name = bounded(&args.name, MAX_NAME_BYTES)?;
    let key = bounded(&args.idempotency_key, 128)?;
    send_value(
        services,
        Request::patch(
            &["v1", "organizations", org],
            serde_json::json!({ "name": name, "idempotency_key": key }),
        )?,
    )
}

fn archive(services: &Services, args: OrganizationArgs) -> Result<serde_json::Value, ServiceError> {
    let org = organization_id(&args.organization_id)?;
    send_value(
        services,
        Request::post(
            &["v1", "organizations", org, "archive"],
            serde_json::json!({}),
        )?,
    )
}

fn domains(services: &Services, args: OrganizationArgs) -> Result<serde_json::Value, ServiceError> {
    let org = organization_id(&args.organization_id)?;
    send_value(
        services,
        Request::get(&["v1", "organizations", org, "domains"]),
    )
}

fn mutation(services: &Services, args: MutationArgs) -> Result<serde_json::Value, ServiceError> {
    let operation = bounded(&args.operation_id, 64)?;
    if !operation
        .chars()
        .all(|character| character.is_ascii_hexdigit() || character == '-')
    {
        return Err(invalid_request());
    }
    send_value(
        services,
        Request::get(&["v1", "organization-mutations", operation]),
    )
}

fn usage(services: &Services, args: UsageArgs) -> Result<serde_json::Value, ServiceError> {
    let org = organization_id(&args.organization_id)?;
    let mut query = Vec::new();
    if let Some(group_by) = args.group_by {
        if !matches!(
            group_by.as_str(),
            "day" | "provider" | "model" | "capability" | "thread"
        ) {
            return Err(invalid_request());
        }
        query.push(("group_by", group_by));
    }
    if let Some(scope) = args.scope {
        if !matches!(scope.as_str(), "self" | "all") {
            return Err(invalid_request());
        }
        query.push(("scope", scope));
    }
    send_value(
        services,
        Request::get(&["v1", "organizations", org, "usage"]).with_query(&query),
    )
}

pub(super) fn send_value(
    services: &Services,
    request: Request<'_>,
) -> Result<serde_json::Value, ServiceError> {
    services
        .runtime
        .block_on(send(services.cloud.as_ref(), request))
}

#[derive(Deserialize)]
struct CreateArgs {
    name: String,
    idempotency_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct OrganizationArgs {
    organization_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct UpdateArgs {
    organization_id: String,
    name: String,
    idempotency_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct MutationArgs {
    operation_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct UsageArgs {
    organization_id: String,
    group_by: Option<String>,
    scope: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::{decode, OrganizationArgs};

    #[test]
    fn desktop_organization_requests_use_the_established_snake_case_keys() {
        let args: OrganizationArgs = decode(serde_json::json!({
            "organization_id": "org-1"
        }))
        .expect("the desktop organization request must decode");

        assert_eq!(args.organization_id, "org-1");
        assert!(decode::<OrganizationArgs>(serde_json::json!({
            "organizationId": "org-1"
        }))
        .is_err());
    }
}

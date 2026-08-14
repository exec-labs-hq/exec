//! Typed organization calls and the finite Tauri commands that expose them.
//!
//! These commands are thin adapters. They never implement role policy, never
//! persist an organization record locally, and never interpret an error beyond
//! passing the server's reviewed contract through. The Go API remains the only
//! authorization boundary.

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::{send, Request};
use crate::reliability::ServiceError;

/// Bounds that mirror the server's own limits, applied before a request leaves
/// the desktop so obviously invalid input never consumes a round trip.
const MAX_NAME_BYTES: usize = 400;
const MAX_INVITEES: usize = 10;
const MAX_IDENTIFIER_BYTES: usize = 64;
const MAX_INVITATION_ID_BYTES: usize = 255;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrganizationView {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub slug: String,
    #[serde(default)]
    pub image_url: String,
    pub verification_status: String,
    #[serde(default)]
    pub archived: bool,
    pub current_role: String,
    pub capabilities: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BootstrapView {
    pub state: String,
    #[serde(default)]
    pub active_organization: Option<OrganizationView>,
    #[serde(default)]
    pub memberships: Vec<OrganizationView>,
    #[serde(default)]
    pub pending_invitations: Vec<serde_json::Value>,
    #[serde(default)]
    pub suggested_name: Option<String>,
}

/// Validate an identifier before it becomes a URL path segment.
fn organization_id(value: &str) -> Result<&str, ServiceError> {
    let valid = value.len() <= MAX_IDENTIFIER_BYTES
        && value.starts_with("org_")
        && value.len() > 4
        && value[4..].chars().all(|c| c.is_ascii_alphanumeric());
    valid.then_some(value).ok_or_else(invalid_request)
}

fn user_id(value: &str) -> Result<&str, ServiceError> {
    let valid = value.len() <= MAX_IDENTIFIER_BYTES
        && value.starts_with("user_")
        && value.len() > 5
        && value[5..].chars().all(|c| c.is_ascii_alphanumeric());
    valid.then_some(value).ok_or_else(invalid_request)
}

fn invalid_request() -> ServiceError {
    ServiceError::new(
        "invalid_request",
        "That workspace action could not be completed.",
        false,
    )
}

fn bounded(value: &str, limit: usize) -> Result<&str, ServiceError> {
    (!value.trim().is_empty() && value.len() <= limit)
        .then_some(value)
        .ok_or_else(invalid_request)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn organization_bootstrap(app: AppHandle) -> Result<BootstrapView, ServiceError> {
    send(&app, Request::get(&["v1", "organizations", "bootstrap"])).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn organization_list(app: AppHandle) -> Result<serde_json::Value, ServiceError> {
    send(&app, Request::get(&["v1", "organizations"])).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn organization_create(
    app: AppHandle,
    name: String,
    idempotency_key: String,
) -> Result<serde_json::Value, ServiceError> {
    let name = bounded(&name, MAX_NAME_BYTES)?;
    let key = bounded(&idempotency_key, 128)?;
    send(
        &app,
        Request::post(
            &["v1", "organizations"],
            serde_json::json!({ "name": name, "idempotency_key": key }),
        )?,
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn organization_get(
    app: AppHandle,
    organization_id: String,
) -> Result<serde_json::Value, ServiceError> {
    let id = self::organization_id(&organization_id)?;
    send(&app, Request::get(&["v1", "organizations", id])).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn organization_update(
    app: AppHandle,
    organization_id: String,
    name: String,
    idempotency_key: String,
) -> Result<serde_json::Value, ServiceError> {
    let id = self::organization_id(&organization_id)?;
    let name = bounded(&name, MAX_NAME_BYTES)?;
    let key = bounded(&idempotency_key, 128)?;
    send(
        &app,
        Request::patch(
            &["v1", "organizations", id],
            serde_json::json!({ "name": name, "idempotency_key": key }),
        )?,
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn organization_archive(
    app: AppHandle,
    organization_id: String,
) -> Result<serde_json::Value, ServiceError> {
    let id = self::organization_id(&organization_id)?;
    send(
        &app,
        Request::post(
            &["v1", "organizations", id, "archive"],
            serde_json::json!({}),
        )?,
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn organization_members_list(
    app: AppHandle,
    organization_id: String,
    cursor: Option<String>,
    limit: Option<u32>,
) -> Result<serde_json::Value, ServiceError> {
    let id = self::organization_id(&organization_id)?;
    let query = page_query(cursor, limit)?;
    send(
        &app,
        Request::get(&["v1", "organizations", id, "members"]).with_query(&query),
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn organization_member_update(
    app: AppHandle,
    organization_id: String,
    user_id: String,
    role: String,
    idempotency_key: String,
) -> Result<serde_json::Value, ServiceError> {
    let id = self::organization_id(&organization_id)?;
    let member = self::user_id(&user_id)?;
    let key = bounded(&idempotency_key, 128)?;
    // The server is the authority on roles; this only rejects obvious garbage
    // before spending a round trip.
    if role != "org:admin" && role != "org:member" {
        return Err(invalid_request());
    }
    send(
        &app,
        Request::patch(
            &["v1", "organizations", id, "members", member],
            serde_json::json!({ "role": role, "idempotency_key": key }),
        )?,
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn organization_member_remove(
    app: AppHandle,
    organization_id: String,
    user_id: String,
    idempotency_key: String,
) -> Result<serde_json::Value, ServiceError> {
    let id = self::organization_id(&organization_id)?;
    let member = self::user_id(&user_id)?;
    let key = bounded(&idempotency_key, 128)?.to_string();
    let query = [("idempotency_key", key)];
    send(
        &app,
        Request::delete(&["v1", "organizations", id, "members", member]).with_query(&query),
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn organization_invitations_list(
    app: AppHandle,
    organization_id: String,
    status: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
) -> Result<serde_json::Value, ServiceError> {
    let id = self::organization_id(&organization_id)?;
    let mut query = page_query(cursor, limit)?;
    if let Some(status) = status {
        if !matches!(
            status.as_str(),
            "pending" | "accepted" | "revoked" | "expired"
        ) {
            return Err(invalid_request());
        }
        query.push(("status", status));
    }
    send(
        &app,
        Request::get(&["v1", "organizations", id, "invitations"]).with_query(&query),
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn organization_invite(
    app: AppHandle,
    organization_id: String,
    emails: Vec<String>,
    role: String,
    idempotency_key: String,
) -> Result<serde_json::Value, ServiceError> {
    let id = self::organization_id(&organization_id)?;
    let key = bounded(&idempotency_key, 128)?;
    if emails.is_empty() || emails.len() > MAX_INVITEES {
        return Err(invalid_request());
    }
    if role != "org:admin" && role != "org:member" {
        return Err(invalid_request());
    }
    send(
        &app,
        Request::post(
            &["v1", "organizations", id, "invitations"],
            serde_json::json!({ "emails": emails, "role": role, "idempotency_key": key }),
        )?,
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn organization_invitation_revoke(
    app: AppHandle,
    organization_id: String,
    invitation_id: String,
    idempotency_key: String,
) -> Result<serde_json::Value, ServiceError> {
    let id = self::organization_id(&organization_id)?;
    let invitation = bounded(&invitation_id, MAX_INVITATION_ID_BYTES)?;
    let key = bounded(&idempotency_key, 128)?;
    send(
        &app,
        Request::post(
            &[
                "v1",
                "organizations",
                id,
                "invitations",
                invitation,
                "revoke",
            ],
            serde_json::json!({ "idempotency_key": key }),
        )?,
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn organization_domains_list(
    app: AppHandle,
    organization_id: String,
) -> Result<serde_json::Value, ServiceError> {
    let id = self::organization_id(&organization_id)?;
    send(&app, Request::get(&["v1", "organizations", id, "domains"])).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn organization_mutation_get(
    app: AppHandle,
    operation_id: String,
) -> Result<serde_json::Value, ServiceError> {
    let operation = bounded(&operation_id, 64)?;
    if !operation.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err(invalid_request());
    }
    send(
        &app,
        Request::get(&["v1", "organization-mutations", operation]),
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn organization_usage_get(
    app: AppHandle,
    organization_id: String,
    group_by: Option<String>,
    scope: Option<String>,
) -> Result<serde_json::Value, ServiceError> {
    let id = self::organization_id(&organization_id)?;
    let mut query: Vec<(&str, String)> = Vec::new();
    if let Some(group_by) = group_by {
        if !matches!(
            group_by.as_str(),
            "day" | "provider" | "model" | "capability" | "thread"
        ) {
            return Err(invalid_request());
        }
        query.push(("group_by", group_by));
    }
    if let Some(scope) = scope {
        if scope != "self" && scope != "all" {
            return Err(invalid_request());
        }
        query.push(("scope", scope));
    }
    send(
        &app,
        Request::get(&["v1", "organizations", id, "usage"]).with_query(&query),
    )
    .await
}

/// Build a bounded page query. The limit is clamped here as well as on the
/// server so a desktop bug cannot ask the database for unbounded work.
fn page_query(
    cursor: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<(&'static str, String)>, ServiceError> {
    let mut query = Vec::with_capacity(2);
    if let Some(cursor) = cursor {
        if cursor.len() > 512 {
            return Err(invalid_request());
        }
        if !cursor.is_empty() {
            query.push(("cursor", cursor));
        }
    }
    if let Some(limit) = limit {
        query.push(("limit", limit.clamp(1, 100).to_string()));
    }
    Ok(query)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifier_guards_reject_path_traversal_and_foreign_shapes() {
        assert!(organization_id("org_2abcXYZ").is_ok());
        for invalid in [
            "org_",
            "org_../../etc",
            "user_1",
            "org_1/members",
            "",
            "org_ä",
        ] {
            assert!(
                organization_id(invalid).is_err(),
                "organization id {invalid:?} must be rejected"
            );
        }
        assert!(user_id("user_2abcXYZ").is_ok());
        for invalid in ["user_", "org_1", "user_1/../x", ""] {
            assert!(
                user_id(invalid).is_err(),
                "user id {invalid:?} must be rejected"
            );
        }
    }

    #[test]
    fn page_limits_are_clamped_before_leaving_the_desktop() {
        assert_eq!(page_query(None, Some(0)).unwrap()[0].1, "1");
        assert_eq!(page_query(None, Some(1_000_000)).unwrap()[0].1, "100");
        assert!(page_query(Some("x".repeat(513)), None).is_err());
        assert!(page_query(Some(String::new()), None).unwrap().is_empty());
    }

    #[test]
    fn bounded_rejects_empty_and_oversized_values() {
        assert!(bounded("Acme", MAX_NAME_BYTES).is_ok());
        assert!(bounded("   ", MAX_NAME_BYTES).is_err());
        assert!(bounded(&"a".repeat(MAX_NAME_BYTES + 1), MAX_NAME_BYTES).is_err());
    }
}

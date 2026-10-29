//! Native Settings operations. Credentials never cross the renderer boundary.
use super::{
    support::{decode, to_json},
    RequestContext,
};
use crate::services::Services;
use exec_domain::auth_session::AuthSessionPort;
use exec_domain::reliability::ServiceError;
use exec_domain::store::mcp_clients::{McpClient, NewMcpClient};
use exec_mcp_protocol::external::ExternalPolicy;
use serde::Deserialize;
use serde_json::{json, Value};

const KEYRING_SERVICE: &str = "com.exec.mcp.clients";

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Create {
    label: String,
    project_id: String,
    thread_id: String,
    toolsets: Vec<String>,
    allow_write: bool,
    allow_external: bool,
    allow_personal_memory: bool,
    expires_in_days: u32,
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Connection {
    connection_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Config {
    connection_id: String,
    client: String,
}

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "mcp_client_list" | "mcp_client_create" | "mcp_client_revoke" | "mcp_client_config"
    )
}

pub(super) fn dispatch(
    services: &Services,
    ctx: &RequestContext,
    name: &str,
    payload: Value,
) -> Result<Value, ServiceError> {
    // A remote caller or agent can never grant itself native application authority.
    if services.session.principal_for(&ctx.subscriber_id).as_ref() != Some(&ctx.principal) {
        return Err(refused());
    }
    let lease = services
        .accounts
        .require(&ctx.principal.user_id)
        .map_err(|_| refused())?;
    let org = ctx.principal.organization_id.as_deref().unwrap_or("");
    let user = &ctx.principal.user_id;
    let now = services.now_ms();
    match name {
        "mcp_client_list" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "snake_case", deny_unknown_fields)]
            struct Empty {}
            let _: Empty = decode(payload)?;
            let clients = services.store.mcp_client_list(user, org).map_err(db)?;
            to_json(
                &clients
                    .iter()
                    .map(|client| record(services, client, now))
                    .collect::<Vec<_>>(),
            )
        }
        "mcp_client_create" => {
            let args: Create = decode(payload)?;
            if args.label.trim().is_empty()
                || args.label.len() > 80
                || !(1..=30).contains(&args.expires_in_days)
            {
                return Err(invalid());
            }
            let thread = services
                .store
                .active_repository_thread(user, &args.thread_id)
                .map_err(db)?
                .ok_or_else(refused)?;
            if thread.repository_id.as_deref() != Some(args.project_id.as_str()) {
                return Err(refused());
            }
            let workspace = std::path::Path::new(&thread.worktree_path)
                .canonicalize()
                .map_err(|_| invalid())?;
            let workspace_path = workspace.to_str().ok_or_else(invalid)?.to_owned();
            let policy = ExternalPolicy {
                toolsets: args.toolsets,
                allow_write: args.allow_write,
                allow_external: args.allow_external,
                personal_memory: args.allow_personal_memory,
            };
            if !policy.valid() || !workspace.is_dir() {
                return Err(invalid());
            }
            let id = format!("mcp_{}", uuid::Uuid::new_v4());
            let mut bytes = [0u8; 32];
            getrandom::getrandom(&mut bytes).map_err(|_| credential_error())?;
            use base64::Engine;
            let token = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes);
            super::mcp_client_credentials::save(KEYRING_SERVICE, &id, &token)
                .map_err(|_| credential_error())?;
            if services.accounts.validate(&lease).is_err()
                || services.session.principal_for(&ctx.subscriber_id).as_ref()
                    != Some(&ctx.principal)
            {
                super::mcp_client_credentials::delete(KEYRING_SERVICE, &id);
                return Err(refused());
            }
            let created = services.store.mcp_client_create(NewMcpClient {
                connection_id: id.clone(),
                credential_hash: super::super::mcp::external_hash(&token),
                user_id: user.clone(),
                organization_id: org.into(),
                account_epoch: lease.epoch,
                label: args.label.trim().into(),
                client_kind: "generic".into(),
                project_id: args.project_id,
                thread_id: args.thread_id,
                workspace_path,
                policy,
                expires_at_ms: now.saturating_add(i64::from(args.expires_in_days) * 86_400_000),
                now_ms: now,
            });
            match created {
                Ok(client) => to_json(&record(services, &client, now)),
                Err(error) => {
                    super::mcp_client_credentials::delete(KEYRING_SERVICE, &id);
                    Err(db(error))
                }
            }
        }
        "mcp_client_revoke" => {
            let args: Connection = decode(payload)?;
            let sessions = services
                .store
                .mcp_client_revoke(user, org, &args.connection_id, now)
                .map_err(db)?;
            for session in sessions {
                services.mcp.retire_external_session(&session.session_id);
            }
            // The durable revocation is authoritative even if an unavailable OS store cannot remove its secret.
            super::mcp_client_credentials::delete(KEYRING_SERVICE, &args.connection_id);
            Ok(Value::Null)
        }
        "mcp_client_config" => {
            let args: Config = decode(payload)?;
            if ![
                "generic",
                "cursor",
                "vscode",
                "claude_code",
                "zed",
                "windsurf",
                "antigravity",
            ]
            .contains(&args.client.as_str())
            {
                return Err(invalid());
            }
            let client = services
                .store
                .mcp_client_list(user, org)
                .map_err(db)?
                .into_iter()
                .find(|client| {
                    client.connection_id == args.connection_id
                        && client.revoked_at_ms.is_none()
                        && client.expires_at_ms > now
                })
                .ok_or_else(refused)?;
            if client.account_epoch != lease.epoch {
                return Err(refused());
            }
            let binary = super::mcp_client_credentials::relay_path().map_err(|_| invalid())?;
            let config = super::mcp_client_config::render(
                &args.client,
                &binary,
                &client.connection_id,
                &client.workspace_path,
                &client.policy,
            )
            .ok_or_else(invalid)?;
            Ok(json!({"config":serde_json::to_string_pretty(&config).map_err(|_| invalid())?}))
        }
        _ => Err(super::support::unsupported(name)),
    }
}

fn record(services: &Services, client: &McpClient, now: i64) -> Value {
    let active_sessions = services
        .store
        .mcp_client_active_session_count(&client.connection_id, now)
        .unwrap_or(0);
    let current = services.accounts.current_account().ok().flatten();
    let needs_approval = current.is_none_or(|account| {
        account.user_id != client.user_id || account.epoch != client.account_epoch
    });
    json!({"connectionId":client.connection_id,"label":client.label,"projectId":client.project_id,
        "threadId":client.thread_id,"workspacePath":client.workspace_path,"toolsets":client.policy.toolsets,
        "allowWrite":client.policy.allow_write,"allowExternal":client.policy.allow_external,
        "allowPersonalMemory":client.policy.personal_memory,"expiresAt":client.expires_at_ms,
        "revokedAt":client.revoked_at_ms,"activeSessions":active_sessions,
        "status":if client.revoked_at_ms.is_some() {"revoked"} else if client.expires_at_ms <= now {"expired"} else if needs_approval {"needs_approval"} else {"active"}})
}
fn refused() -> ServiceError {
    ServiceError::new(
        "not_allowed",
        "This connection's access is not valid.",
        false,
    )
}
fn invalid() -> ServiceError {
    ServiceError::new(
        "invalid_request",
        "Choose a workspace and valid connection permissions.",
        false,
    )
}
fn db(_: String) -> ServiceError {
    ServiceError::internal()
}
fn credential_error() -> ServiceError {
    ServiceError::new(
        "credential_store_unavailable",
        "Your device could not save the connection securely. Try again.",
        true,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn management_requests_use_strict_snake_case_wire_keys() {
        let request = json!({"label":"Editor","project_id":"p","thread_id":"t","toolsets":["browser"],"allow_write":false,"allow_external":false,"allow_personal_memory":false,"expires_in_days":1});
        assert!(decode::<Create>(request.clone()).is_ok());
        let mut camel = request;
        camel.as_object_mut().unwrap().remove("project_id");
        camel["projectId"] = json!("p");
        assert!(decode::<Create>(camel).is_err());
        assert!(decode::<Connection>(json!({"connection_id":"mcp_1"})).is_ok());
        assert!(decode::<Connection>(json!({"connectionId":"mcp_1"})).is_err());
    }
    #[test]
    fn an_agent_or_remote_connection_cannot_create_or_read_approvals() {
        let root = tempfile::tempdir().unwrap();
        let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
        let context = RequestContext {
            principal: exec_domain::VerifiedPrincipal {
                user_id: "u".into(),
                organization_id: None,
                organization_role: None,
            },
            subscriber_id: "untrusted".into(),
            control: None,
        };
        for name in [
            "mcp_client_list",
            "mcp_client_create",
            "mcp_client_revoke",
            "mcp_client_config",
        ] {
            let error = dispatch(&daemon.services, &context, name, json!({})).unwrap_err();
            assert_eq!(error.code, "not_allowed");
        }
    }
}

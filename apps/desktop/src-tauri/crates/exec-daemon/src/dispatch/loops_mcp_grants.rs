//! Owner-scoped Loop custom MCP grant operations (`loop_mcp_grant_{list,upsert,revoke}`).

use exec_domain::reliability::ServiceError;
use exec_domain::store::loops::mcp_grants::{LoopMcpTransport, UpsertLoopMcpGrant};
use serde::Deserialize;
use serde_json::{json, Value};

use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

#[derive(Deserialize)]
struct ListArgs {
    #[serde(alias = "loopId")]
    loop_id: String,
}

#[derive(Deserialize)]
struct UpsertArgs {
    #[serde(default)]
    id: Option<String>,
    #[serde(alias = "loopId")]
    loop_id: String,
    #[serde(alias = "serverId")]
    server_id: String,
    transport: LoopMcpTransport,
    #[serde(alias = "endpointOrCommand")]
    endpoint_or_command: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default, alias = "allowedEffects")]
    allowed_effects: Vec<String>,
    #[serde(default, alias = "secretRef")]
    secret_ref: Option<String>,
    #[serde(default, alias = "expectedVersion")]
    expected_version: Option<i64>,
}

#[derive(Deserialize)]
struct RevokeArgs {
    #[serde(alias = "loopId")]
    loop_id: String,
    #[serde(alias = "serverId")]
    server_id: String,
    #[serde(default, alias = "expectedVersion")]
    expected_version: Option<i64>,
}

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "loop_mcp_grant_list" | "loop_mcp_grant_upsert" | "loop_mcp_grant_revoke"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: Value,
) -> Result<Value, ServiceError> {
    let user_id = context.principal.user_id.trim();
    if user_id.is_empty() {
        return Err(ServiceError::new(
            "not_allowed",
            "Sign in to manage Loop MCP grants.",
            false,
        ));
    }

    match name {
        "loop_mcp_grant_list" => {
            let args: ListArgs = decode(payload)?;
            services
                .remote_tools
                .verify_loop_owner(user_id, &args.loop_id)?;
            let grants = services
                .store
                .list_loop_mcp_grants(user_id, &args.loop_id)
                .map_err(map_grant_error)?;
            to_json(&grants)
        }
        "loop_mcp_grant_upsert" => {
            let args: UpsertArgs = decode(payload)?;
            let saved = services
                .store
                .upsert_loop_mcp_grant(&UpsertLoopMcpGrant {
                    id: args.id.as_deref(),
                    user_id,
                    loop_id: &args.loop_id,
                    server_id: &args.server_id,
                    transport: args.transport,
                    endpoint_or_command: &args.endpoint_or_command,
                    args: &args.args,
                    allowed_effects: &args.allowed_effects,
                    secret_ref: args.secret_ref.as_deref(),
                    expected_version: args.expected_version,
                    now_ms: services.now_ms(),
                })
                .map_err(map_grant_error)?;
            to_json(&saved)
        }
        "loop_mcp_grant_revoke" => {
            let args: RevokeArgs = decode(payload)?;
            services
                .remote_tools
                .verify_loop_owner(user_id, &args.loop_id)?;
            let revoked = services
                .store
                .revoke_loop_mcp_grant(
                    user_id,
                    &args.loop_id,
                    &args.server_id,
                    args.expected_version,
                    services.now_ms(),
                )
                .map_err(map_grant_error)?;
            Ok(json!({
                "revoked": revoked.is_some(),
                "grant": revoked,
            }))
        }
        other => Err(unsupported(other)),
    }
}

fn map_grant_error(error: String) -> ServiceError {
    match error.as_str() {
        "Loop is unavailable." => {
            ServiceError::new("loop_unavailable", "That Loop is unavailable.", false)
        }
        "Loop MCP grant input is not valid." => ServiceError::new("invalid_request", error, false),
        "This MCP grant changed since you loaded it. Reload and try again." => {
            ServiceError::new("conflict", error, true)
        }
        _ => ServiceError::new(
            "loops_unavailable",
            "Loop MCP grants are unavailable right now. Try again.",
            true,
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::boot::boot_test_fixture;
    use exec_domain::VerifiedPrincipal;
    use rusqlite::params;

    #[test]
    fn loop_mcp_grant_dispatch_enforces_owner_scoping_and_optimistic_versioning() {
        let root = tempfile::tempdir().unwrap();
        let wt = root.path().join("wt");
        std::fs::create_dir_all(&wt).unwrap();
        let daemon = boot_test_fixture(root.path()).unwrap();
        {
            let conn = daemon.services.store.lock_connection().unwrap();
            conn.execute_batch(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES ('u1','u1@x.com',1,1),('u2','u2@x.com',1,1);",
            ).unwrap();
            conn.execute(
                "INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('r1','u1','R','local',?1,'main',1,1)",
                params![wt.to_str().unwrap()],
            ).unwrap();
            conn.execute(
                "INSERT INTO loops(id,user_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms) VALUES('l1','u1','r1','l-slug','L','G',1,1)",
                [],
            ).unwrap();
        }
        let ctx_u1 = RequestContext {
            principal: VerifiedPrincipal {
                user_id: "u1".into(),
                organization_id: None,
                organization_role: None,
            },
            subscriber_id: "s1".into(),
            control: None,
        };
        let ctx_u2 = RequestContext {
            principal: VerifiedPrincipal {
                user_id: "u2".into(),
                organization_id: None,
                organization_role: None,
            },
            subscriber_id: "s2".into(),
            control: None,
        };

        let created = dispatch(
            &daemon.services,
            &ctx_u1,
            "loop_mcp_grant_upsert",
            json!({
                "loop_id": "l1",
                "server_id": "github",
                "transport": "http",
                "endpoint_or_command": "https://api.githubcopilot.com/mcp/",
                "allowed_effects": ["read"]
            }),
        )
        .unwrap();
        assert_eq!(created["serverId"], "github");
        assert_eq!(created["version"], 1);

        // Foreign user cannot list or revoke `u1`'s Loop grants.
        assert_eq!(
            dispatch(
                &daemon.services,
                &ctx_u2,
                "loop_mcp_grant_list",
                json!({ "loop_id": "l1" })
            )
            .unwrap_err()
            .code,
            "not_allowed"
        );

        let listed = dispatch(
            &daemon.services,
            &ctx_u1,
            "loop_mcp_grant_list",
            json!({ "loop_id": "l1" }),
        )
        .unwrap();
        assert_eq!(listed.as_array().unwrap().len(), 1);

        let revoked = dispatch(
            &daemon.services,
            &ctx_u1,
            "loop_mcp_grant_revoke",
            json!({ "loop_id": "l1", "server_id": "github", "expected_version": 1 }),
        )
        .unwrap();
        assert_eq!(revoked["revoked"], true);
        assert!(revoked["grant"]["revokedAtMs"].as_i64().is_some());
    }
}

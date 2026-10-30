//! Settings authority belongs exclusively to the current native Console channel.
use super::{support::to_json, RequestContext};
use crate::services::Services;
use exec_domain::{
    auth_session::AuthSessionPort, harness_host::runtime::user_mcp, reliability::ServiceError,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Empty {}

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "user_mcp_server_list"
            | "user_mcp_server_upsert"
            | "user_mcp_server_remove"
            | "user_mcp_server_reset"
    )
}
pub(super) fn dispatch(
    services: &Services,
    ctx: &RequestContext,
    name: &str,
    payload: Value,
) -> Result<Value, ServiceError> {
    if services.session.principal_for(&ctx.subscriber_id).as_ref() != Some(&ctx.principal) {
        return Err(refused());
    }
    let lease = services
        .accounts
        .require(&ctx.principal.user_id)
        .map_err(|_| refused())?;
    services
        .session
        .with_native_principal(&ctx.subscriber_id, &ctx.principal, || {
            services.accounts.validate(&lease).map_err(|_| refused())?;
            let secrets = services.harness.secrets.as_ref();
            let user = &ctx.principal.user_id;
            let result = match name {
                "user_mcp_server_list" => {
                    let _: Empty = decode(payload)?;
                    user_mcp::list(secrets, user)
                }
                "user_mcp_server_reset" => {
                    let _: Empty = decode(payload)?;
                    user_mcp::reset(secrets, user)
                }
                "user_mcp_server_upsert" => user_mcp::upsert(secrets, user, decode(payload)?),
                "user_mcp_server_remove" => {
                    #[derive(Deserialize)]
                    #[serde(rename_all = "snake_case", deny_unknown_fields)]
                    struct Remove {
                        expected_revision: u64,
                        id: String,
                    }
                    let input: Remove = decode(payload)?;
                    user_mcp::remove(secrets, user, input.expected_revision, &input.id)
                }
                _ => return Err(super::support::unsupported(name)),
            }?;
            services.accounts.validate(&lease).map_err(|_| refused())?;
            to_json(&result)
        })
}
fn decode<T: for<'de> Deserialize<'de>>(payload: Value) -> Result<T, ServiceError> {
    serde_json::from_value(payload).map_err(|_| {
        ServiceError::new(
            "invalid_request",
            "Check the server connection details and try again.",
            false,
        )
    })
}
fn refused() -> ServiceError {
    ServiceError::new(
        "not_allowed",
        "Sign in to manage your tool connections.",
        false,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn malformed_settings_never_echo_credentials() {
        #[derive(Deserialize)]
        struct Input {
            _secret: Vec<String>,
        }
        let error = decode::<Input>(serde_json::json!({"_secret":"private-marker"}))
            .err()
            .unwrap();
        assert!(!error.message.contains("private-marker"));
    }
    #[test]
    fn remote_and_agent_callers_cannot_access_saved_servers() {
        let root = tempfile::tempdir().unwrap();
        let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
        let ctx = RequestContext {
            principal: exec_domain::VerifiedPrincipal {
                user_id: "u".into(),
                organization_id: None,
                organization_role: None,
            },
            subscriber_id: "remote".into(),
            control: None,
        };
        for operation in [
            "user_mcp_server_list",
            "user_mcp_server_upsert",
            "user_mcp_server_remove",
            "user_mcp_server_reset",
        ] {
            assert_eq!(
                dispatch(&daemon.services, &ctx, operation, serde_json::json!({}))
                    .unwrap_err()
                    .code,
                "not_allowed"
            );
        }
    }
}

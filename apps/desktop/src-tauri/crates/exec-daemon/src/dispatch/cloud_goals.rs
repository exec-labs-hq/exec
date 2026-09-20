//! Team Goal projection reads through the bounded cloud gateway.

use exec_domain::cloud_api::goals::{self, GoalListRequest};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    name == "cloud_goal_list"
}

pub(super) fn dispatch(
    services: &Services,
    _context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "cloud_goal_list" => {
            let args: ListArgs = decode(payload)?;
            let page = services.runtime.block_on(goals::list_goals(
                services.cloud.as_ref(),
                &args.organization_id,
                GoalListRequest {
                    cloud_repository_id: args.cloud_repository_id,
                    cursor: args.cursor,
                    limit: args.limit,
                },
            ))?;
            to_json(&page)
        }
        other => Err(unsupported(other)),
    }
}

#[derive(Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ListArgs {
    organization_id: String,
    cloud_repository_id: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supports_only_the_goal_list_operation() {
        assert!(supports("cloud_goal_list"));
        assert!(!supports("cloud_loop_list"));
        assert!(!supports("cloud_goal_get"));
    }

    #[test]
    fn list_arguments_are_strict_snake_case_and_allow_nullable_filters() {
        let args: ListArgs = decode(serde_json::json!({
            "organization_id": "org_acme",
            "cloud_repository_id": null,
            "cursor": null,
            "limit": null,
        }))
        .unwrap();
        assert_eq!(
            args,
            ListArgs {
                organization_id: "org_acme".into(),
                cloud_repository_id: None,
                cursor: None,
                limit: None,
            }
        );

        for invalid in [
            serde_json::json!({"organizationId": "org_acme"}),
            serde_json::json!({
                "organization_id": "org_acme",
                "repository_name": "vox"
            }),
            serde_json::json!({
                "organization_id": "org_acme",
                "cloud_repository_id": "repo_1",
                "unexpected": true
            }),
        ] {
            let error = decode::<ListArgs>(invalid).unwrap_err();
            assert_eq!(error.code, "invalid_request");
        }
    }
}

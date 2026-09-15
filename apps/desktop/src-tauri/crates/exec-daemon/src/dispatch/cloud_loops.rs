use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::{decode, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "cloud_loop_list" | "cloud_loop_get" | "cloud_loop_runs"
    )
}

pub(super) fn dispatch(
    services: &Services,
    _context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "cloud_loop_list" => {
            let args: ListArgs = decode(payload)?;
            services
                .runtime
                .block_on(exec_domain::cloud_api::loops::list_loops(
                    services.cloud.as_ref(),
                    &args.organization_id,
                    args.project_id,
                    args.cursor,
                    args.limit,
                ))
        }
        "cloud_loop_get" => {
            let args: GetArgs = decode(payload)?;
            services
                .runtime
                .block_on(exec_domain::cloud_api::loops::get_loop(
                    services.cloud.as_ref(),
                    &args.organization_id,
                    &args.loop_id,
                ))
        }
        "cloud_loop_runs" => {
            let args: RunsArgs = decode(payload)?;
            services
                .runtime
                .block_on(exec_domain::cloud_api::loops::list_runs(
                    services.cloud.as_ref(),
                    &args.organization_id,
                    &args.loop_id,
                    args.cursor,
                    args.limit,
                ))
        }
        other => Err(unsupported(other)),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ListArgs {
    organization_id: String,
    project_id: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct GetArgs {
    organization_id: String,
    loop_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RunsArgs {
    organization_id: String,
    loop_id: String,
    cursor: Option<String>,
    limit: Option<u32>,
}

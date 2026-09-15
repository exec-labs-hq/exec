use exec_domain::exec::current_task::{prepare_declaration, read_declaration, CurrentTaskRead};
use exec_domain::exec::valid_slug;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::to_json;
use super::common::{authorized_root, invalid_request};
use crate::services::Services;

pub(super) fn prepare(
    services: &Services,
    user_id: String,
    args: Args,
) -> Result<serde_json::Value, ServiceError> {
    if !valid_slug(&args.slug) {
        return Err(invalid_request());
    }
    prepare_declaration(
        &authorized_root(services, args.worktree_path, user_id)?,
        &args.slug,
    )?;
    to_json(&())
}

pub(super) fn read(
    services: &Services,
    user_id: String,
    args: Args,
) -> Result<serde_json::Value, ServiceError> {
    if !valid_slug(&args.slug) {
        return Err(invalid_request());
    }
    let result: CurrentTaskRead = read_declaration(
        &authorized_root(services, args.worktree_path, user_id)?,
        &args.slug,
    );
    to_json(&result)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct Args {
    pub(super) slug: String,
    pub(super) worktree_path: String,
}

//! Built-in skill viewing and safe, machine-local skill publication.

use exec_domain::cloud_api::orchestration::{self as cloud, SkillInput};
use exec_domain::orchestration::skills;
use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

use super::support::{active_org, home_root, store_error, viewer_org};
use crate::dispatch::RequestContext;
use crate::services::Services;

const PUBLISH_HOME_UNAVAILABLE: &str = "Exec could not find a place to publish this skill.";
const REPAIR_HOME_UNAVAILABLE: &str = "Exec could not find a place to publish its skills.";

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "orchestration_list_skills" => list_skills(services, context),
        "orchestration_save_skill" => save_skill(services, context, decode(payload)?),
        "orchestration_delete_skill" => delete_skill(services, context, decode(payload)?),
        "orchestration_publish_skill" => publish_skill(services, context, decode(payload)?),
        "orchestration_skill_status" => skill_status(services),
        "orchestration_read_skill" => read_skill(decode(payload)?),
        "orchestration_install_skills" => install_skills(services),
        other => Err(super::super::support::unsupported(other)),
    }
}

fn list_skills(
    services: &Services,
    context: &RequestContext,
) -> Result<serde_json::Value, ServiceError> {
    let skills = match viewer_org(&context.principal) {
        Some(organization_id) => services
            .runtime
            .block_on(cloud::list_skills(services.cloud.as_ref(), organization_id))?,
        None => Vec::new(),
    };
    to_json(&skills)
}

fn save_skill(
    services: &Services,
    context: &RequestContext,
    args: SaveSkillArgs,
) -> Result<serde_json::Value, ServiceError> {
    let organization_id = active_org(&context.principal)?;
    if args.skill.name.trim().is_empty() {
        return Err(ServiceError::new(
            "invalid_request",
            "Give this skill a name.",
            false,
        ));
    }
    to_json(&services.runtime.block_on(cloud::save_skill(
        services.cloud.as_ref(),
        organization_id,
        args.skill,
    ))?)
}

fn delete_skill(
    services: &Services,
    context: &RequestContext,
    args: SkillArgs,
) -> Result<serde_json::Value, ServiceError> {
    let organization_id = active_org(&context.principal)?;
    services.runtime.block_on(cloud::delete_skill(
        services.cloud.as_ref(),
        organization_id,
        &args.skill_id,
    ))?;
    to_json(&())
}

fn publish_skill(
    services: &Services,
    context: &RequestContext,
    args: SkillArgs,
) -> Result<serde_json::Value, ServiceError> {
    let organization_id = active_org(&context.principal)?;
    let skill = services
        .runtime
        .block_on(cloud::list_skills(services.cloud.as_ref(), organization_id))?
        .into_iter()
        .find(|skill| skill.id == args.skill_id)
        .ok_or_else(|| {
            ServiceError::new("skill_unavailable", "That skill is unavailable.", false)
        })?;
    let home = home_root(services, PUBLISH_HOME_UNAVAILABLE)?;
    skills::publish_user_skill(
        &services.store,
        home,
        &skill.slug,
        &skill.name,
        &skill.body,
        services.now_ms(),
    );
    to_json(&services.store.skill_installations().map_err(store_error)?)
}

fn skill_status(services: &Services) -> Result<serde_json::Value, ServiceError> {
    to_json(&services.store.skill_installations().map_err(store_error)?)
}

fn read_skill(args: ReadSkillArgs) -> Result<serde_json::Value, ServiceError> {
    let body = skills::skill_body(&args.name)
        .map(str::to_owned)
        .ok_or_else(|| {
            ServiceError::new("skill_unavailable", "That skill is unavailable.", false)
        })?;
    to_json(&body)
}

fn install_skills(services: &Services) -> Result<serde_json::Value, ServiceError> {
    let home = home_root(services, REPAIR_HOME_UNAVAILABLE)?;
    skills::repair(&services.store, home, services.now_ms());
    to_json(&services.store.skill_installations().map_err(store_error)?)
}

fn decode<T: for<'de> Deserialize<'de>>(payload: serde_json::Value) -> Result<T, ServiceError> {
    super::super::support::decode(payload)
}

fn to_json<T: Serialize>(value: &T) -> Result<serde_json::Value, ServiceError> {
    super::super::support::to_json(value)
}

#[derive(Deserialize)]
struct SaveSkillArgs {
    skill: SkillInput,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SkillArgs {
    skill_id: String,
}

#[derive(Deserialize)]
struct ReadSkillArgs {
    name: String,
}

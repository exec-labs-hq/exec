//! Built-in skill viewing and safe, machine-local skill publication.

use exec_domain::cloud_api::orchestration::{self as cloud, SkillInput, SkillReads};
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
        "orchestration_list_all_skills" => list_all_skills(services, context),
        "orchestration_list_skills" => list_skills(services, context),
        "orchestration_get_skill" => get_skill(services, context, decode(payload)?),
        "orchestration_save_skill" => save_skill(services, context, decode(payload)?),
        "orchestration_delete_skill" => delete_skill(services, context, decode(payload)?),
        "orchestration_publish_skill" => publish_skill(services, context, decode(payload)?),
        "orchestration_skill_status" => skill_status(services),
        "orchestration_read_skill" => read_skill(services, context, decode(payload)?),
        "orchestration_list_skill_files" => list_skill_files(services, context, decode(payload)?),
        "orchestration_read_skill_file" => read_skill_file(services, context, decode(payload)?),
        "orchestration_install_skills" => install_skills(services, context),
        other => Err(super::super::support::unsupported(other)),
    }
}

fn list_skills(
    services: &Services,
    context: &RequestContext,
) -> Result<serde_json::Value, ServiceError> {
    let skills = match viewer_org(&context.principal) {
        Some(organization_id) => services.runtime.block_on(cloud::list_skill_summaries(
            services.cloud.as_ref(),
            organization_id,
            SkillReads::from_switch(),
        ))?,
        None => Vec::new(),
    };
    to_json(&skills)
}

/// One skill with its body, read when a person opens, edits or publishes it.
fn get_skill(
    services: &Services,
    context: &RequestContext,
    args: SkillArgs,
) -> Result<serde_json::Value, ServiceError> {
    let organization_id = viewer_org(&context.principal).ok_or_else(skill_unavailable)?;
    to_json(&services.runtime.block_on(cloud::get_skill(
        services.cloud.as_ref(),
        organization_id,
        &args.skill_id,
        SkillReads::from_switch(),
    ))?)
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
    let skill = services.runtime.block_on(cloud::get_skill(
        services.cloud.as_ref(),
        organization_id,
        &args.skill_id,
        SkillReads::from_switch(),
    ))?;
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

fn resolve_skill_roots(services: &Services, context: &RequestContext) -> Vec<std::path::PathBuf> {
    let mut roots = Vec::new();
    if let Ok(workspace) = services.store.load_workspace(&context.principal.user_id) {
        for repo in workspace.repositories {
            roots.push(std::path::PathBuf::from(repo.path));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        if !roots.contains(&cwd) {
            roots.push(cwd);
        }
    }
    if let Ok(home) = home_root(services, REPAIR_HOME_UNAVAILABLE) {
        let home_buf = home.to_path_buf();
        if !roots.contains(&home_buf) {
            roots.push(home_buf);
        }
    }
    roots
}

fn list_all_skills(
    services: &Services,
    context: &RequestContext,
) -> Result<serde_json::Value, ServiceError> {
    let roots = resolve_skill_roots(services, context);
    let all = skills::discover_all_skills(&roots);
    to_json(&all)
}

fn read_skill(
    services: &Services,
    context: &RequestContext,
    args: ReadSkillArgs,
) -> Result<serde_json::Value, ServiceError> {
    let roots = resolve_skill_roots(services, context);
    let body = skills::find_skill_body(&roots, &args.name).ok_or_else(|| {
        ServiceError::new("skill_unavailable", "That skill is unavailable.", false)
    })?;
    to_json(&body)
}

fn list_skill_files(
    services: &Services,
    context: &RequestContext,
    args: ReadSkillArgs,
) -> Result<serde_json::Value, ServiceError> {
    let roots = resolve_skill_roots(services, context);
    let files = skills::list_skill_files(&roots, &args.name).ok_or_else(skill_unavailable)?;
    to_json(&files)
}

fn read_skill_file(
    services: &Services,
    context: &RequestContext,
    args: ReadSkillFileArgs,
) -> Result<serde_json::Value, ServiceError> {
    let roots = resolve_skill_roots(services, context);
    let body =
        skills::read_skill_file(&roots, &args.name, &args.path).map_err(|error| match error {
            skills::BrowseError::Unavailable => skill_unavailable(),
            skills::BrowseError::NotDisplayable => ServiceError::new(
                "skill_file_not_displayable",
                "This file is too large or is not text.",
                false,
            ),
        })?;
    to_json(&body)
}

fn skill_unavailable() -> ServiceError {
    ServiceError::new("skill_unavailable", "That skill is unavailable.", false)
}

fn install_skills(
    services: &Services,
    context: &RequestContext,
) -> Result<serde_json::Value, ServiceError> {
    let home = home_root(services, REPAIR_HOME_UNAVAILABLE)?;
    skills::repair(&services.store, home, services.now_ms());

    if let Ok(workspace) = services.store.load_workspace(&context.principal.user_id) {
        for repo in workspace.repositories {
            let path = std::path::Path::new(&repo.path);
            if path.is_dir() {
                let _ = skills::publish_reviewer_guide(path);
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        let _ = skills::publish_reviewer_guide(&cwd);
    }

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

#[derive(Deserialize)]
struct ReadSkillFileArgs {
    name: String,
    path: String,
}

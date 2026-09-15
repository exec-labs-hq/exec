use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

use exec_domain::exec::{
    read_current, resolve_plan_slug, scan_active_worktrees, unambiguous_bindings, valid_bounded_id,
    valid_slug, PlanWorktreeBindingResult, WorktreePlanResult, MAX_DOCUMENTS,
};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::to_json;
use super::common::{
    authorized_root, claim_error, implementation_result, internal, invalid_request, simple_id,
};
use crate::services::Services;

pub(super) fn bind(
    services: &Services,
    user_id: String,
    args: BindArgs,
) -> Result<serde_json::Value, ServiceError> {
    if !simple_id(&args.plan_id) || !simple_id(&args.thread_id) {
        return Err(invalid_request());
    }
    let root = authorized_root(services, args.worktree_path, user_id.clone())?;
    let binding = services
        .store
        .bind_plan_worktree(
            &user_id,
            &args.plan_id,
            &args.thread_id,
            &root.to_string_lossy(),
        )
        .map_err(|_| exec_domain::exec::path_error())?;
    to_json(&PlanWorktreeBindingResult {
        plan_id: binding.plan_id,
        slug: None,
        thread_id: binding.thread_id,
        worktree_path: binding.worktree_path,
    })
}

pub(super) fn get_implementation(
    services: &Services,
    user_id: String,
    args: PlanArgs,
) -> Result<serde_json::Value, ServiceError> {
    if !valid_bounded_id(&args.plan_id) {
        return Err(invalid_request());
    }
    let worktree = services
        .store
        .plan_implementation_worktree(&user_id, &args.plan_id)
        .map_err(internal)?;
    to_json(&worktree.map(implementation_result))
}

pub(super) fn claim_implementation(
    services: &Services,
    user_id: String,
    args: ClaimArgs,
) -> Result<serde_json::Value, ServiceError> {
    if !valid_bounded_id(&args.plan_id)
        || !valid_bounded_id(&args.thread_id)
        || !valid_bounded_id(&args.confirmed_plan_revision_id)
    {
        return Err(invalid_request());
    }
    let worktree = services
        .store
        .claim_plan_implementation_worktree(
            &user_id,
            &args.plan_id,
            &args.thread_id,
            &args.confirmed_plan_revision_id,
        )
        .map_err(claim_error)?;
    to_json(&implementation_result(worktree))
}

pub(super) fn release_implementation(
    services: &Services,
    user_id: String,
    args: PlanArgs,
) -> Result<serde_json::Value, ServiceError> {
    if !valid_bounded_id(&args.plan_id) {
        return Err(invalid_request());
    }
    to_json(
        &services
            .store
            .release_unusable_plan_implementation_worktree(&user_id, &args.plan_id)
            .map_err(internal)?,
    )
}

pub(super) fn list(
    services: &Services,
    user_id: String,
) -> Result<serde_json::Value, ServiceError> {
    let bindings = services
        .store
        .list_plan_worktree_bindings(&user_id)
        .map_err(internal)?;
    let values: Vec<_> = bindings
        .into_iter()
        .map(|binding| PlanWorktreeBindingResult {
            slug: resolve_plan_slug(Path::new(&binding.worktree_path), &binding.plan_id),
            plan_id: binding.plan_id,
            thread_id: binding.thread_id,
            worktree_path: binding.worktree_path,
        })
        .collect();
    to_json(&values)
}

pub(super) fn scan(
    services: &Services,
    user_id: String,
) -> Result<serde_json::Value, ServiceError> {
    let workspace = services.store.load_workspace(&user_id).map_err(internal)?;
    let mut found = Vec::new();
    for thread in &workspace.threads {
        let root = Path::new(&thread.worktree_path);
        let Ok(entries) = fs::read_dir(root.join(".exec").join("plans")) else {
            continue;
        };
        for entry in entries.flatten().take(MAX_DOCUMENTS) {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if !file_type.is_dir() || file_type.is_symlink() {
                continue;
            }
            let Some(slug) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            if !valid_slug(&slug) {
                continue;
            }
            let plan_id = read_current(root, &slug).ok().and_then(|(manifest, _)| {
                (manifest.slug == slug
                    && !manifest.plan_id.is_empty()
                    && manifest.plan_id.len() <= 128)
                    .then_some(manifest.plan_id)
            });
            found.push(WorktreePlanResult {
                thread_id: thread.id.clone(),
                worktree_path: thread.worktree_path.clone(),
                slug,
                plan_id,
            });
        }
    }
    to_json(&found)
}

pub(super) fn recover(
    services: &Services,
    user_id: String,
) -> Result<serde_json::Value, ServiceError> {
    let workspace = services.store.load_workspace(&user_id).map_err(internal)?;
    let threads: HashMap<_, _> = workspace
        .threads
        .iter()
        .map(|thread| (thread.id.as_str(), thread))
        .collect();
    let mut recovered = Vec::new();
    let mut bound_plans = HashSet::new();
    for binding in services
        .store
        .list_plan_worktree_bindings(&user_id)
        .map_err(internal)?
    {
        let Some(thread) = threads.get(binding.thread_id.as_str()) else {
            continue;
        };
        let Some(slug) = resolve_plan_slug(Path::new(&thread.worktree_path), &binding.plan_id)
        else {
            continue;
        };
        bound_plans.insert(binding.plan_id.clone());
        recovered.push(PlanWorktreeBindingResult {
            plan_id: binding.plan_id,
            slug: Some(slug),
            thread_id: thread.id.clone(),
            worktree_path: thread.worktree_path.clone(),
        });
    }
    for candidate in unambiguous_bindings(scan_active_worktrees(&workspace.threads)) {
        if !bound_plans.insert(candidate.plan_id.clone()) {
            continue;
        }
        let binding = services
            .store
            .bind_plan_worktree(
                &user_id,
                &candidate.plan_id,
                &candidate.thread_id,
                &candidate.worktree_path,
            )
            .map_err(internal)?;
        recovered.push(PlanWorktreeBindingResult {
            plan_id: binding.plan_id,
            slug: Some(candidate.slug),
            thread_id: binding.thread_id,
            worktree_path: binding.worktree_path,
        });
    }
    to_json(&recovered)
}

#[derive(Deserialize)]
pub(super) struct PlanArgs {
    pub(super) plan_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct BindArgs {
    pub(super) plan_id: String,
    pub(super) thread_id: String,
    pub(super) worktree_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct ClaimArgs {
    pub(super) plan_id: String,
    pub(super) thread_id: String,
    pub(super) confirmed_plan_revision_id: String,
}

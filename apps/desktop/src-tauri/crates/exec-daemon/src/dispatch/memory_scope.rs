//! Native UI repository aliases resolve once; agent checkout bindings bypass this adapter.
use super::support::{db_error, to_json};
use crate::services::Services;
use exec_domain::reliability::ServiceError;
use exec_memory_protocol::ProjectSummary;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn canonical_payload(
    services: &Services,
    user: &str,
    mut payload: Value,
) -> Result<Value, ServiceError> {
    for field in ["project_id", "scope_id"] {
        if let Some(value) = payload.get(field).and_then(Value::as_str) {
            let canonical = canonical_scope(services, user, value)?;
            payload[field] = Value::String(canonical);
        }
    }
    Ok(payload)
}

#[derive(Debug, Clone)]
pub(super) struct OwnedProject {
    pub scope_id: String,
    pub display_name: String,
    pub legacy_id: Option<String>,
    pub root_path: String,
}

fn canonical_scope(
    services: &Services,
    user: &str,
    selected: &str,
) -> Result<String, ServiceError> {
    if exec_memoryd::scope::is_opaque_project_scope(selected) {
        return Ok(selected.into());
    }
    resolve_owned_project_for_write(services, user, selected).map(|owned| owned.scope_id)
}

/// Resolve and verify user ownership of a project scope in a single pass.
pub(super) fn resolve_owned_project_for_write(
    services: &Services,
    user: &str,
    selected: &str,
) -> Result<OwnedProject, ServiceError> {
    if !exec_memoryd::scope::is_opaque_project_scope(selected) {
        // Look up authority before inspecting Git. Renderer input cannot choose an arbitrary path.
        let repository = services
            .store
            .repository(user, selected)
            .map_err(db_error)?;
        let repository = match repository {
            Some(repository) => Some(repository),
            None => services
                .store
                .repository_by_path(user, selected)
                .map_err(db_error)?,
        };
        if let Some(repository) = repository {
            let scope_id =
                exec_memoryd::scope::resolve_memory_scope(&repository.path).ok_or_else(|| {
                    ServiceError::new("unavailable", "The project checkout is unavailable.", false)
                })?;
            return Ok(OwnedProject {
                scope_id,
                display_name: repository.name,
                legacy_id: Some(repository.id),
                root_path: repository.path,
            });
        }
        if services
            .store
            .registered_roots(user)
            .map_err(db_error)?
            .iter()
            .any(|root| root == selected)
        {
            let scope_id =
                exec_memoryd::scope::resolve_memory_scope(selected).ok_or_else(|| {
                    ServiceError::new("unavailable", "The project checkout is unavailable.", false)
                })?;
            return Ok(OwnedProject {
                scope_id,
                display_name: exec_memoryd::projects::display_name_from_workspace(Some(selected)),
                legacy_id: None,
                root_path: selected.to_owned(),
            });
        }
        return Err(ServiceError::new(
            "unauthorized",
            "Choose an available project.",
            false,
        ));
    }

    let workspace = services.store.load_workspace(user).map_err(db_error)?;
    for repository in workspace.repositories {
        if exec_memoryd::scope::resolve_memory_scope(&repository.path).as_deref() == Some(selected)
        {
            return Ok(OwnedProject {
                scope_id: selected.to_owned(),
                display_name: repository.name,
                legacy_id: Some(repository.id),
                root_path: repository.path,
            });
        }
    }
    for root in services.store.registered_roots(user).map_err(db_error)? {
        if exec_memoryd::scope::resolve_memory_scope(&root).as_deref() == Some(selected) {
            return Ok(OwnedProject {
                scope_id: selected.to_owned(),
                display_name: exec_memoryd::projects::display_name_from_workspace(Some(&root)),
                legacy_id: None,
                root_path: root,
            });
        }
    }
    Err(ServiceError::new(
        "unauthorized",
        "Choose an available project.",
        false,
    ))
}

/// UI-only aliases preserve the internal protocol and legacy MCP response shapes.
pub(super) fn project_options(
    services: &Services,
    user: &str,
    projects: &[ProjectSummary],
) -> Result<Value, ServiceError> {
    let workspace = services.store.load_workspace(user).map_err(db_error)?;
    let mut aliases = BTreeMap::<String, BTreeSet<String>>::new();
    for repository in workspace.repositories {
        if let Some(id) = exec_memoryd::scope::resolve_memory_scope(&repository.path) {
            aliases
                .entry(id)
                .or_default()
                .extend([repository.id, repository.path]);
        }
    }
    let mut value = to_json(&projects)?;
    for project in value.as_array_mut().ok_or_else(ServiceError::internal)? {
        let id = project["project_id"]
            .as_str()
            .ok_or_else(ServiceError::internal)?;
        let scopes = aliases.get(id).cloned().unwrap_or_default();
        project["scope_aliases"] = to_json(&scopes)?;
    }
    Ok(value)
}

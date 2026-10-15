//! Console-only `memory_create`: verifies project ownership, then writes through memoryd.
use super::memory_args::CreateArgs;
use super::memory_scope::{resolve_owned_project_for_write, OwnedProject};
use super::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;
use exec_domain::reliability::ServiceError;
use exec_memory_protocol::{MemoryOp, MemoryResult, MemoryScopeKind};
use exec_memoryd::db::note_access::NO_PROJECT;
use serde_json::Value;

fn observe_project_checkout(
    mgr: &crate::memory::MemoryManager,
    rt: &tokio::runtime::Handle,
    owned: &OwnedProject,
) -> Result<(), ServiceError> {
    rt.block_on(mgr.query(MemoryOp::ObserveProject {
        project_id: owned.scope_id.clone(),
        display_name: owned.display_name.clone(),
        legacy_scope_id: owned.legacy_id.clone(),
        root_path: Some(owned.root_path.clone()),
    }))?;
    Ok(())
}

pub(super) fn dispatch_create(
    services: &Services,
    context: &RequestContext,
    mgr: &crate::memory::MemoryManager,
    rt: &tokio::runtime::Handle,
    payload: Value,
) -> Result<Value, ServiceError> {
    if context.delegated_actor.is_some() {
        return Err(ServiceError::new(
            "unauthorized",
            "Direct memory creation is only available in the Console.",
            false,
        ));
    }
    let (mut draft, operation_id) = decode::<CreateArgs>(payload)?.into_draft();
    let owned = if draft.scope_kind == MemoryScopeKind::Project {
        let raw_scope = draft
            .scope_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                ServiceError::new("invalid_request", "choose a project for this memory", false)
            })?;
        let owned =
            resolve_owned_project_for_write(services, &context.principal.user_id, raw_scope)?;
        draft.scope_id = Some(owned.scope_id.clone());
        Some(owned)
    } else {
        None
    };
    let op = || MemoryOp::CreateMemory {
        draft: draft.clone(),
        operation_id: operation_id.clone(),
    };
    let result = match rt.block_on(mgr.query(op())) {
        Err(err) if err.message.contains(NO_PROJECT) => {
            if let Some(owned) = owned.as_ref() {
                observe_project_checkout(mgr, rt, owned)?;
            }
            rt.block_on(mgr.query(op()))?
        }
        other => other?,
    };
    match result {
        MemoryResult::CreateMemory(r) => to_json(&r),
        _ => Err(ServiceError::internal()),
    }
}

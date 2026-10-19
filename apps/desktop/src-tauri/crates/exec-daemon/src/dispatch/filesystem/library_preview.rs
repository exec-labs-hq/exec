//! Exact manifest-file grants for generated media, including private drafts.
use std::path::Path;

use exec_domain::fs::{library_root, list_library_generations};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Args {
    path: String,
    generation: Option<Generation>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Generation {
    repository_id: String,
    thread_id: Option<String>,
    generation_id: String,
}

pub(super) fn authorize(
    services: &Services,
    context: &RequestContext,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: Args = decode(payload)?;
    let user = &context.principal.user_id;
    let Some(generation) = args.generation else {
        let roots = services
            .store
            .registered_roots(user)
            .map_err(|_| ServiceError::internal())?;
        let path = exec_domain::fs::ensure_registered_path(Path::new(&args.path), &roots)
            .map_err(|_| unavailable())?;
        return to_json(&serde_json::json!({"path":path,"roots":roots}));
    };
    let root = library_root(
        &services.store,
        user,
        &generation.repository_id,
        generation.thread_id.as_deref(),
    )?;
    let page = list_library_generations(&root, generation.thread_id.as_deref());
    let item = page
        .generations
        .iter()
        .find(|item| item.id == generation.generation_id && item.path == args.path)
        .ok_or_else(unavailable)?;
    // Recheck ownership after the scan, just as the Library inventory does.
    let latest = library_root(
        &services.store,
        user,
        &generation.repository_id,
        generation.thread_id.as_deref(),
    )?;
    if latest != root {
        return Err(unavailable());
    }
    // This is a file grant, not access to its parent or the private draft tree.
    to_json(&serde_json::json!({"path":item.path,"roots":[item.path],"exact_path":true}))
}

fn unavailable() -> ServiceError {
    ServiceError::new("io_failed", "This file is unavailable.", true)
}

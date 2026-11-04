//! Exact manifest-file grants for generated media, including private drafts.
use std::path::Path;

use exec_domain::auth_session::AuthSessionPort;
use exec_domain::fs::{library_root, list_library_generations};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Args {
    /// Empty for a personal resource, which is named by identity only.
    #[serde(default)]
    path: String,
    generation: Option<Generation>,
    #[serde(default)]
    personal: Option<Personal>,
}

/// A personal chat's declared file or document, by opaque identity.
#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Personal {
    thread_id: String,
    resource_id: String,
    #[serde(default)]
    claim: Option<exec_domain::tasks::PersonalClaim>,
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
    if let Some(personal) = args.personal {
        if args.generation.is_some() || !args.path.is_empty() {
            return Err(unavailable());
        }
        return personal_grant(services, user, &personal);
    }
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

/// An exact-file grant for one file of the owner's personal chat. No registered root is involved:
/// the capability is minted on this file alone, so a registered root is never widened.
fn personal_grant(
    services: &Services,
    user: &str,
    personal: &Personal,
) -> Result<serde_json::Value, ServiceError> {
    let lease = services
        .accounts
        .require(user)
        .map_err(|_| ServiceError::new("signed_out", "Sign in to continue.", false))?;
    let target = exec_domain::tasks::PersonalTarget {
        user: &lease.user_id,
        thread: &personal.thread_id,
        resource_id: &personal.resource_id,
        claim: personal.claim.as_ref(),
        now_ms: services.now_ms(),
    };
    let grant = services
        .tasks
        .personal_document_grant(&services.store, &target)
        .map_err(|_| unavailable())?;
    services
        .accounts
        .validate(&lease)
        .map_err(|_| ServiceError::new("signed_out", "Sign in to continue.", false))?;
    // The identity was read from the descriptor the checks ran on; the shell must open the same
    // inode with the same size and time before it mints. Inode, size and time, not a byte hash.
    to_json(&serde_json::json!({
        "path": grant.path, "roots": [grant.path], "exact_path": true,
        "admitted": {
            "device": grant.device, "inode": grant.inode, "size": grant.size,
            "modified_ns": grant.modified_ns.to_string(),
        }
    }))
}

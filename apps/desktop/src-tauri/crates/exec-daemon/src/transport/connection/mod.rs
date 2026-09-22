//! The one connection engine used by every daemon transport.

mod frames;
mod model;
mod outbound;
mod requests;
mod serve;

pub(crate) use model::{AuthenticatedConnection, ConnectionAccess, ConnectionIo, PrincipalSource};
pub(crate) use requests::dispatch_verified_delegated_file;
pub(crate) use serve::{drain, serve_authenticated};

pub(crate) use serve::SubscriptionState;

/// A delegated worker may inspect its own durable state, never sibling work or
/// parent conversation metadata. The operation keeps its wire name while its
/// response is narrowed to the granted worker record.
fn status_for_worker(mut result: serde_json::Value, worker_id: &str) -> serde_json::Value {
    let Some(run) = result.as_object_mut() else {
        return serde_json::Value::Null;
    };
    let worker = run
        .get_mut("workers")
        .and_then(serde_json::Value::as_array_mut)
        .and_then(|workers| {
            workers
                .iter()
                .find(|worker| {
                    worker.get("id").and_then(serde_json::Value::as_str) == Some(worker_id)
                })
                .cloned()
        });
    worker.map_or(
        serde_json::Value::Null,
        |worker| serde_json::json!({ "worker": worker }),
    )
}

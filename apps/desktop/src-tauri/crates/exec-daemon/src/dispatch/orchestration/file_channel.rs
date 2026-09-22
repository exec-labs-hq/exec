//! Bounded daemon sweep for signed, worktree-local delegated requests.
//!
//! Files are only a delivery mechanism.  The request is authenticated against
//! the daemon-held capability, fenced against its live attempt, passed through
//! the ordinary delegated authorization path, and durably receipted before an
//! inbox reply is published.

#[path = "file_channel/envelope.rs"]
mod envelope;
#[path = "file_channel/io.rs"]
mod io;
#[path = "file_channel/status.rs"]
mod status;

use std::fs;
use std::path::Path;

use exec_domain::store::orchestration::FileChannelWorker;
use serde_json::json;

use self::envelope::RequestEnvelope;
use self::io::{discard, read_regular_file, valid_id, write_reply, MAX_REPLY_BYTES};
use self::status::{mirror_status, reconcile_status_cache};
use crate::delegation::FileEnvelopeProof;
use crate::services::Services;
use crate::transport::connection::dispatch_verified_delegated_file;

const MAX_REQUESTS_PER_WORKER: usize = 16;
const MAX_OUTBOX_FILE_BYTES: u64 = 256 * 1024;
const MAX_SETTLED_RUNS_PER_SWEEP: i64 = 32;
/// Global ceiling on requests processed in one sweep, across all workers.
///
/// Each request performs durable, fsync'd writes (a receipt and a reply), so
/// sweep time is bound by disk latency. Without a global cap, a large tree all
/// reporting at once could make a single sweep run long enough to delay the
/// wake pump that shares its thread. This bounds one tick's work; any backlog
/// drains on the next tick, and nothing is lost because the outbox files
/// remain until they are processed.
const MAX_REQUESTS_PER_SWEEP: usize = 256;

/// Drain a bounded page for every durable live worker, then mirror its status.
/// Errors are isolated to one file so one malformed or unavailable worktree
/// cannot prevent another worker from being served on this heartbeat.
pub(crate) fn sweep(services: &Services) {
    reclaim_settled_run_directories(services);
    let Ok(workers) = services.store.live_file_channel_workers() else {
        eprintln!("[execd] file control worker lookup failed");
        return;
    };
    reconcile_status_cache(&workers);
    let mut budget = MAX_REQUESTS_PER_SWEEP;
    for worker in workers {
        let Ok(directory) = services.store.prepare_file_channel_worker_directory(
            &worker.user_id,
            &worker.run_id,
            &worker.worker_id,
        ) else {
            continue;
        };
        let directory = Path::new(&directory);
        // Status mirroring is a cheap read and stays on for every worker so the
        // UI never goes stale, even once the request budget is spent.
        mirror_status(services, &worker, directory);
        if budget > 0 {
            budget -= drain_outbox(services, &worker, directory, budget);
        }
    }
}

/// Reconcile crash leftovers once when the daemon starts.
///
/// The Store supplies each exact worktree that has ever owned a control Run,
/// plus the non-settled Run ids that still belong there. The filesystem helper
/// rejects path-like ids and symlinks before it removes anything.
pub(crate) fn sweep_orphaned_run_directories(services: &Services) {
    let Ok(worktrees) = services.store.file_channel_worktrees() else {
        eprintln!("[execd] file control orphan lookup failed");
        return;
    };
    for worktree in worktrees {
        if exec_domain::exec::file_channel::sweep_orphaned_run_directories(
            Path::new(&worktree.worktree_path),
            &worktree.live_run_ids,
        )
        .is_err()
        {
            eprintln!("[execd] file control orphan cleanup failed");
        }
    }
}

/// A settled control run no longer accepts files. Removing its exact, validated
/// run directory on the ordinary heartbeat makes cleanup recoverable after a
/// crash without giving a background task broad worktree deletion authority.
fn reclaim_settled_run_directories(services: &Services) {
    let Ok(runs) = services
        .store
        .settled_file_channel_runs(MAX_SETTLED_RUNS_PER_SWEEP)
    else {
        return;
    };
    for run in runs {
        let _ = exec_domain::exec::file_channel::remove_run_directory(
            Path::new(&run.worktree_path),
            &run.run_id,
        );
    }
}

/// Process this worker's oldest outbox files and return how many were handled.
/// The page is bounded by both the per-worker limit and the sweep's remaining
/// global budget, so no single worker can consume the whole tick.
fn drain_outbox(
    services: &Services,
    worker: &FileChannelWorker,
    directory: &Path,
    budget: usize,
) -> usize {
    let page = MAX_REQUESTS_PER_WORKER.min(budget);
    if page == 0 {
        return 0;
    }
    let outbox = directory.join("outbox");
    let Ok(entries) = fs::read_dir(&outbox) else {
        return 0;
    };
    let mut requests = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let path = entry.path();
            let name = entry.file_name();
            let name = name.to_str()?;
            let id = name.strip_suffix(".json")?;
            valid_id(id).then(|| (id.to_owned(), path))
        })
        .collect::<Vec<_>>();
    requests.sort_by(|left, right| left.0.cmp(&right.0));
    let mut processed = 0;
    for (file_id, path) in requests.into_iter().take(page) {
        let _ = process_request(services, worker, directory, &file_id, &path);
        processed += 1;
    }
    processed
}

fn process_request(
    services: &Services,
    owner: &FileChannelWorker,
    directory: &Path,
    file_id: &str,
    path: &Path,
) -> Result<(), ()> {
    let bytes = match read_regular_file(path, MAX_OUTBOX_FILE_BYTES) {
        Ok(bytes) => bytes,
        Err(_) => return discard(path),
    };
    let request = match RequestEnvelope::parse(&bytes) {
        Ok(request) => request,
        Err(()) => return discard(path),
    };
    let Some(signature) = request.signature() else {
        return discard(path);
    };

    // A. Check the proof before trusting an outbox location or doing any
    // lookup that can create an effect.
    let canonical = request.canonical_bytes();
    let proof = FileEnvelopeProof {
        run_id: &request.run,
        worker_id: &request.worker,
        generation: request.generation,
        canonical: &canonical,
        signature: &signature,
    };
    let Some(actor) = services
        .delegations
        .authenticate_file_envelope(services.store.as_ref(), &proof)
    else {
        return discard(path);
    };
    // B. The signed body must belong to the worker whose durable folder this
    // file came from. The filename is also part of the reply-routing fence.
    if request.worker != owner.worker_id || request.id != file_id {
        return discard(path);
    }
    // C. Stale attempts may never reach a dispatcher, even with a still-live
    // capability. `owner` came from the live attempt query for this tick.
    if request.run != owner.run_id || request.generation != owner.generation {
        return discard(path);
    }
    if !services
        .delegations
        .is_live_file_actor(&actor, services.now_ms())
    {
        return discard(path);
    }
    // D. Reserve the replay key before the handler can create an effect. A
    // crash after the handler commits leaves the bounded pending reply behind,
    // so a retry is safely answered without invoking that effect a second time.
    let pending_reply = interrupted_reply(&request.id);
    let receipt = services
        .store
        .record_processed_file_request(
            &request.run,
            &request.worker,
            &request.id,
            &pending_reply,
            services.now_ms(),
        )
        .map_err(|_| ())?;
    if !receipt.inserted {
        write_reply(directory, &request.id, receipt.reply_json.as_bytes())?;
        return discard(path);
    }

    let reply = match dispatch_verified_delegated_file(services, &actor, &request.op, request.args)
    {
        Ok(result) => encode_reply(&request.id, true, result),
        Err(error) => encode_reply(
            &request.id,
            false,
            json!({
                "code": error.code,
                "message": error.message,
            }),
        ),
    };
    let reply = reply.unwrap_or_else(|| response_too_large_reply(&request.id));
    let receipt = services
        .store
        .complete_processed_file_request(
            &request.run,
            &request.worker,
            &request.id,
            &pending_reply,
            &reply,
        )
        .unwrap_or_else(
            |_| exec_domain::store::orchestration::ProcessedRequestWrite {
                reply_json: pending_reply,
                created_at_ms: services.now_ms(),
                inserted: false,
            },
        );
    write_reply(directory, &request.id, receipt.reply_json.as_bytes())?;
    discard(path)
}

fn encode_reply(id: &str, ok: bool, value: serde_json::Value) -> Option<String> {
    let reply = if ok {
        json!({ "schema": "exec.reply/1", "id": id, "ok": true, "result": value })
    } else {
        json!({ "schema": "exec.reply/1", "id": id, "ok": false, "error": value })
    };
    let reply = serde_json::to_string(&reply).ok()?;
    (reply.len() <= MAX_REPLY_BYTES).then_some(reply)
}

fn response_too_large_reply(id: &str) -> String {
    serde_json::to_string(&json!({
        "schema": "exec.reply/1",
        "id": id,
        "ok": false,
        "error": {
            "code": "response_too_large",
            "message": "The request returned too much data.",
        },
    }))
    .expect("bounded reply serializes")
}

fn interrupted_reply(id: &str) -> String {
    serde_json::to_string(&json!({
        "schema": "exec.reply/1",
        "id": id,
        "ok": false,
        "error": {
            "code": "unavailable",
            "message": "The previous request did not finish. Send a new request if it is still needed.",
        },
    }))
    .expect("bounded pending reply serializes")
}

#[cfg(test)]
#[path = "file_channel/tests.rs"]
mod tests;

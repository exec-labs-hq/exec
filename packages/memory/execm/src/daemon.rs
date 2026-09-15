//! Stdio daemon loop for the `execm` memory sidecar.
//!
//! Reads NDJSON requests on stdin, writes NDJSON responses on stdout (see
//! `protocol.rs`); diagnostics go to stderr only, matching the existing
//! audio-engine/TS-sidecar convention so multiplexed logs never corrupt the wire
//! protocol. Boots with a `ready` line, then loops until `shutdown` or EOF.
//!
//! Plain English: this file keeps the long-running helper process alive. A
//! reader thread owns stdin and a worker owns the store, so a multi-minute
//! index cannot make the process deaf to "stop" and "quit".
//!
//! Concurrency shape (one reader thread + one worker thread):
//!
//! ```text
//! stdin ─► reader thread ─┬─ cancel/shutdown ─► CancelToken of in-flight op
//!                         └─ everything else ─► bounded queue ─► worker ─► stdout
//! ```
//!
//! The store stays single-threaded (the worker owns `&mut MemoryService`), so
//! this adds responsiveness without adding data races or locking around state.

use std::collections::VecDeque;
use std::io::{self, BufRead, Write};
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread;

use anyhow::Result;

use crate::cancel::CancelToken;
use crate::cli::Args;
use crate::protocol::{Request, Response};
use crate::service::MemoryService;

/// Bounded queue between transport and worker. Healthy depth is ~0; a full
/// queue is a service-health event that is reported per request rather than
/// silently dropped or allowed to grow without limit.
const WORK_QUEUE_CAPACITY: usize = 64;

/// User-safe terminal message for an operation the user asked to stop.
const CANCELLED_MESSAGE: &str = "cancelled";

/// Upper bound on remembered cancellations for requests that are still queued.
/// Cancellation is rare, so this only needs to survive the queue depth.
const MAX_TRACKED_CANCELLATIONS: usize = 64;

// --- process helpers --------------------------------------------------------

fn diag(msg: &str) {
    eprintln!("[execm] {msg}");
}

fn send(out: &mut impl Write, resp: &Response) -> io::Result<()> {
    let line = crate::protocol::encode(resp);
    writeln!(out, "{line}")?;
    out.flush()
}

/// Serialize one response onto the shared stdout.
///
/// Both the reader thread (rejections, malformed input) and the worker
/// (results) write, so the lock makes each NDJSON line atomic; interleaved
/// fragments would corrupt the wire protocol.
fn send_shared(out: &Mutex<io::Stdout>, resp: &Response) -> io::Result<()> {
    let mut guard = match out.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    send(&mut *guard, resp)
}

/// The operation the worker is executing right now, if any.
struct InFlight {
    id: String,
    cancel: CancelToken,
}

/// Cancellation state shared by the reader thread and the worker.
///
/// One mutex covers both fields so a cancel can never interleave between
/// "is it running?" and "remember it for when it starts".
#[derive(Default)]
struct Control {
    in_flight: Option<InFlight>,
    /// Long-operation ids cancelled while still queued. Without this a cancel
    /// that arrives before the worker dequeues the request would be lost and
    /// the operation would run to completion despite the user stopping it.
    cancelled_while_queued: VecDeque<String>,
}

impl Control {
    /// Raise cancellation for `target`, or for whatever is running when
    /// `target` is `None` (shutdown).
    fn request_cancel(&mut self, target: Option<&str>) {
        if let Some(current) = self.in_flight.as_ref() {
            if target.is_none_or(|target| target == current.id) {
                current.cancel.cancel();
                diag(&format!("cancelling in-flight request {}", current.id));
                return;
            }
        }
        let Some(target) = target else { return };
        if self.cancelled_while_queued.iter().any(|id| id == target) {
            return;
        }
        if self.cancelled_while_queued.len() >= MAX_TRACKED_CANCELLATIONS {
            self.cancelled_while_queued.pop_front();
        }
        self.cancelled_while_queued.push_back(target.to_string());
        diag(&format!(
            "recorded cancellation for queued request {target}"
        ));
    }

    /// True when `id` was cancelled before the worker could start it.
    fn take_queued_cancellation(&mut self, id: &str) -> bool {
        let Some(position) = self
            .cancelled_while_queued
            .iter()
            .position(|queued| queued == id)
        else {
            return false;
        };
        self.cancelled_while_queued.remove(position);
        true
    }
}

fn with_control<T>(control: &Mutex<Control>, apply: impl FnOnce(&mut Control) -> T) -> T {
    match control.lock() {
        Ok(mut guard) => apply(&mut guard),
        Err(poisoned) => apply(&mut poisoned.into_inner()),
    }
}

/// Best-effort request id recovery from a raw line, used only on the rejection
/// and malformed-input paths so a client always learns the fate of its request.
fn recover_request_id(line: &str) -> Option<String> {
    serde_json::from_str::<serde_json::Value>(line)
        .ok()
        .and_then(|value| {
            value
                .get("id")
                .and_then(|id| id.as_str())
                .map(str::to_owned)
        })
}

// --- daemon -----------------------------------------------------------------

/// Run the memory sidecar until stdin closes or a `shutdown` request arrives.
pub fn run(args: Args) -> Result<()> {
    let mut service = match MemoryService::open(args) {
        Ok(s) => s,
        Err(e) => {
            diag(&format!("fatal: store open failed: {e}"));
            std::process::exit(1);
        }
    };

    let stdout = Arc::new(Mutex::new(io::stdout()));
    send_shared(
        &stdout,
        &Response::Ready {
            v: crate::protocol::PROTOCOL_VERSION,
        },
    )?;

    let control: Arc<Mutex<Control>> = Arc::new(Mutex::new(Control::default()));
    let (requests, incoming) = sync_channel::<Request>(WORK_QUEUE_CAPACITY);

    // Transport thread: never blocks on the worker, so `cancel` and `shutdown`
    // are observed while a long operation is still running.
    let reader = {
        let stdout = stdout.clone();
        let control = control.clone();
        thread::Builder::new()
            .name("execm-stdin-reader".into())
            .spawn(move || read_requests(&stdout, &control, &requests))
            .expect("execm reader thread starts")
    };

    // Worker: sole owner of the store, so state stays single-threaded.
    for req in incoming {
        let long_id = long_request_id(&req).map(str::to_owned);
        let cancel = CancelToken::new();
        if let Some(id) = &long_id {
            // A cancel that arrived while this request was queued is honoured
            // before any work starts.
            if with_control(&control, |control| control.take_queued_cancellation(id)) {
                send_shared(
                    &stdout,
                    &Response::Error {
                        id: id.clone(),
                        message: CANCELLED_MESSAGE.into(),
                    },
                )?;
                continue;
            }
            with_control(&control, |control| {
                control.in_flight = Some(InFlight {
                    id: id.clone(),
                    cancel: cancel.clone(),
                });
            });
            send_shared(
                &stdout,
                &Response::Progress {
                    id: id.clone(),
                    phase: "running".into(),
                },
            )?;
        }
        let response = handle_request(&mut service, req, &cancel);
        if long_id.is_some() {
            with_control(&control, |control| control.in_flight = None);
        }
        if let Some(response) = response {
            send_shared(&stdout, &response)?;
        }
    }

    // The reader dropped its sender: stdin reached EOF or a shutdown arrived.
    let _ = reader.join();
    diag(&format!("shutting down ({} nodes in store)", service.len()));
    Ok(())
}

/// Read and classify every request line until shutdown or EOF.
///
/// Returns when the sender should be dropped, which ends the worker loop.
fn read_requests(
    stdout: &Mutex<io::Stdout>,
    control: &Mutex<Control>,
    requests: &SyncSender<Request>,
) {
    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { return };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req = match crate::protocol::parse_line(trimmed) {
            Ok(req) => req,
            Err(error) => {
                match recover_request_id(trimmed) {
                    Some(id) => {
                        let _ = send_shared(
                            stdout,
                            &Response::Error {
                                id,
                                message: "invalid request".into(),
                            },
                        );
                    }
                    None => diag(&format!("bad request line without id: {error}")),
                }
                continue;
            }
        };
        match req {
            // Control frames are handled here, never queued: queueing them
            // behind a long operation is exactly the deadlock this avoids.
            Request::Shutdown => {
                with_control(control, |control| control.request_cancel(None));
                return;
            }
            Request::Cancel { target } => {
                with_control(control, |control| control.request_cancel(Some(&target)));
            }
            req => match requests.try_send(req) {
                Ok(()) => {}
                // Backpressure is reported to the owning request instead of
                // being dropped silently or queued without bound.
                Err(TrySendError::Full(_)) => match recover_request_id(trimmed) {
                    Some(id) => {
                        let _ = send_shared(
                            stdout,
                            &Response::Error {
                                id,
                                message: "memory service is busy".into(),
                            },
                        );
                    }
                    None => diag("dropped a request without an id while the queue was full"),
                },
                // The worker is gone, so the process is already tearing down.
                Err(TrySendError::Disconnected(_)) => return,
            },
        }
    }
}

fn long_request_id(req: &Request) -> Option<&str> {
    match req {
        Request::IndexWorkspace { id, .. }
        | Request::Export { id, .. }
        | Request::Import { id, .. } => Some(id),
        _ => None,
    }
}

/// Execute one request against the store.
///
/// `cancel` is polled by long operations only; ordinary reads and writes are
/// short, transactional, and complete as a unit.
fn handle_request(
    service: &mut MemoryService,
    req: Request,
    cancel: &CancelToken,
) -> Option<Response> {
    match req {
        Request::Hello { v } => {
            // Handshake happens once at boot via `ready`; a stray hello is
            // harmless. A version mismatch is only logged (not fatal) — the TS
            // client is responsible for refusing to talk further.
            if v != crate::protocol::PROTOCOL_VERSION {
                diag(&format!(
                    "host hello v{v} != execm v{}",
                    crate::protocol::PROTOCOL_VERSION
                ));
            }
            None
        }
        // Control frames never reach the worker: the reader thread handles them
        // so they cannot queue behind a long operation.
        Request::Cancel { .. } | Request::Shutdown => None,
        Request::Search {
            id,
            query,
            filters,
            limit,
        } => {
            let out = service.search(query, filters, limit);
            Some(Response::Result {
                id,
                hits: out.hits,
                latency_ms: out.latency_ms,
            })
        }
        Request::Open {
            id,
            r#ref,
            max_bytes,
        } => Some(Response::OpenResult {
            id,
            text: service.open_text(&r#ref, max_bytes),
        }),
        Request::Get { id, target } => Some(Response::GetResult {
            id,
            node: service.get(&target),
        }),
        Request::List {
            id,
            filters,
            limit,
            cursor,
        } => {
            let out = service.list(filters, limit, cursor);
            Some(Response::ListResult {
                id,
                nodes: out.nodes,
                next_cursor: out.next_cursor,
            })
        }
        Request::CodeSearch {
            id,
            query,
            workspace_id,
            mode,
            limit,
        } => {
            let out = service.code_search(query, workspace_id, mode, limit);
            Some(Response::CodeResult {
                id,
                refs: out.refs,
                latency_ms: out.latency_ms,
            })
        }
        Request::IndexWorkspace {
            id,
            workspace_id,
            root,
        } => match service.index_workspace(workspace_id, root, cancel) {
            Ok(Some(indexed)) => Some(Response::IndexAck { id, indexed }),
            // Cancelled mid-walk: terminal, and the previous index is intact.
            Ok(None) => Some(Response::Error {
                id,
                message: CANCELLED_MESSAGE.into(),
            }),
            Err(e) => Some(Response::Error {
                id,
                message: e.to_string(),
            }),
        },
        Request::Write { id, node, edges } => match service.write(node, edges) {
            Ok(()) => Some(Response::Ack { id }),
            Err(e) => Some(Response::Error {
                id,
                message: e.to_string(),
            }),
        },
        Request::Create { id, node, edges } => match service.create(node, edges) {
            Ok(node) => Some(Response::NodeResult { id, node }),
            Err(e) => Some(Response::Error {
                id,
                message: e.to_string(),
            }),
        },
        Request::Update { id, target, patch } => match service.update(&target, patch) {
            Ok(node) => Some(Response::NodeResult { id, node }),
            Err(e) => Some(Response::Error {
                id,
                message: e.to_string(),
            }),
        },
        Request::Delete { id, target } | Request::Forget { id, target } => {
            match service.delete(&target) {
                Ok(()) => Some(Response::Ack { id }),
                Err(e) => Some(Response::Error {
                    id,
                    message: e.to_string(),
                }),
            }
        }
        Request::Pin { id, target, pinned } => match service.set_pinned(&target, pinned) {
            Ok(node) => Some(Response::NodeResult { id, node }),
            Err(e) => Some(Response::Error {
                id,
                message: e.to_string(),
            }),
        },
        Request::Stats { id } => Some(Response::StatsResult {
            id,
            stats: service.stats(),
        }),
        Request::Export { id, user_id } => {
            let (nodes, edges, truncated) = service.export(user_id.as_deref());
            Some(Response::ExportResult {
                id,
                nodes,
                edges,
                truncated,
            })
        }
        Request::Import { id, nodes, edges } => match service.import(nodes, edges) {
            Ok(imported) => Some(Response::ImportResult { id, imported }),
            Err(e) => Some(Response::Error {
                id,
                message: e.to_string(),
            }),
        },
        Request::StandingContext { id, scope } => Some(Response::Result {
            id,
            hits: service.standing_context(&scope),
            latency_ms: 0.0,
        }),
        Request::Prefetch {
            id,
            partial,
            epoch,
            scope,
        } => {
            service.prefetch(partial, epoch, scope);
            Some(Response::Ack { id })
        }
        Request::ConsumePrefetch {
            id,
            final_text,
            epoch,
            scope,
        } => Some(Response::Result {
            id,
            hits: service.consume_prefetch(final_text, epoch, scope),
            latency_ms: 0.0,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn control_with_in_flight(id: &str) -> (Control, CancelToken) {
        let cancel = CancelToken::new();
        let control = Control {
            in_flight: Some(InFlight {
                id: id.to_string(),
                cancel: cancel.clone(),
            }),
            cancelled_while_queued: VecDeque::new(),
        };
        (control, cancel)
    }

    #[test]
    fn cancelling_the_in_flight_request_raises_its_token() {
        let (mut control, cancel) = control_with_in_flight("i1");
        control.request_cancel(Some("i1"));
        assert!(cancel.is_cancelled());
        // The in-flight path must not also record a queued cancellation.
        assert!(control.cancelled_while_queued.is_empty());
    }

    #[test]
    fn shutdown_cancels_whatever_is_running() {
        let (mut control, cancel) = control_with_in_flight("i1");
        control.request_cancel(None);
        assert!(cancel.is_cancelled());
    }

    #[test]
    fn shutdown_with_nothing_running_records_nothing() {
        let mut control = Control::default();
        control.request_cancel(None);
        assert!(control.cancelled_while_queued.is_empty());
    }

    /// A cancel that arrives before the worker dequeues the request must be
    /// honoured, not lost: otherwise the operation runs to completion after the
    /// user stopped it.
    #[test]
    fn cancelling_a_queued_request_is_remembered_and_consumed_once() {
        let mut control = Control::default();
        control.request_cancel(Some("i2"));
        assert!(control.take_queued_cancellation("i2"));
        assert!(!control.take_queued_cancellation("i2"));
    }

    #[test]
    fn cancelling_another_request_leaves_the_in_flight_token_alone() {
        let (mut control, cancel) = control_with_in_flight("i1");
        control.request_cancel(Some("i2"));
        assert!(!cancel.is_cancelled());
        assert!(control.take_queued_cancellation("i2"));
    }

    #[test]
    fn duplicate_cancellations_are_not_tracked_twice() {
        let mut control = Control::default();
        control.request_cancel(Some("i1"));
        control.request_cancel(Some("i1"));
        assert_eq!(control.cancelled_while_queued.len(), 1);
    }

    #[test]
    fn tracked_cancellations_stay_bounded() {
        let mut control = Control::default();
        for index in 0..(MAX_TRACKED_CANCELLATIONS * 2) {
            control.request_cancel(Some(&format!("id{index}")));
        }
        assert_eq!(
            control.cancelled_while_queued.len(),
            MAX_TRACKED_CANCELLATIONS
        );
        // The oldest entry was evicted, the newest retained.
        assert!(!control.take_queued_cancellation("id0"));
        assert!(
            control.take_queued_cancellation(&format!("id{}", MAX_TRACKED_CANCELLATIONS * 2 - 1))
        );
    }

    #[test]
    fn control_frames_never_reach_the_worker() {
        let data_dir = tempfile::tempdir().expect("tempdir");
        let mut service = MemoryService::open(Args {
            data_dir: data_dir.path().to_path_buf(),
            dev_plaintext: true,
        })
        .expect("test service opens");
        let cancel = CancelToken::never();
        assert!(handle_request(
            &mut service,
            Request::Cancel {
                target: "i1".into()
            },
            &cancel
        )
        .is_none());
        assert!(handle_request(&mut service, Request::Shutdown, &cancel).is_none());
    }
}

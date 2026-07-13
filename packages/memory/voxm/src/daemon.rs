//! Stdio daemon loop for the `voxm` memory sidecar.
//!
//! Reads NDJSON requests on stdin, writes NDJSON responses on stdout (see
//! `protocol.rs`); diagnostics go to stderr only, matching the existing
//! `voxd`/TS-sidecar convention so multiplexed logs never corrupt the wire
//! protocol. Boots with a `ready` line, then loops until `shutdown` or EOF.
//!
//! Plain English: this file keeps the long-running helper process alive. It
//! owns transport only: read one request line, call `MemoryService`, and write
//! one response line back.

use std::io::{self, BufRead, Write};

use anyhow::Result;

use crate::cli::Args;
use crate::protocol::{Request, Response};
use crate::service::MemoryService;

// --- process helpers --------------------------------------------------------

fn diag(msg: &str) {
    eprintln!("[voxm] {msg}");
}

fn send(out: &mut impl Write, resp: &Response) {
    let line = crate::protocol::encode(resp);
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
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

    let stdin = io::stdin();
    let mut stdout = io::stdout();
    send(
        &mut stdout,
        &Response::Ready {
            v: crate::protocol::PROTOCOL_VERSION,
        },
    );

    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req = match crate::protocol::parse_line(trimmed) {
            Ok(r) => r,
            Err(e) => {
                diag(&format!("bad request line ignored: {e}"));
                continue;
            }
        };
        if matches!(req, Request::Shutdown) {
            break;
        }
        if let Some(resp) = handle_request(&mut service, req) {
            send(&mut stdout, &resp);
        }
    }

    diag(&format!("shutting down ({} nodes in store)", service.len()));
    Ok(())
}

fn handle_request(service: &mut MemoryService, req: Request) -> Option<Response> {
    match req {
        Request::Hello { v } => {
            // Handshake happens once at boot via `ready`; a stray hello is
            // harmless. A version mismatch is only logged (not fatal) — the TS
            // client is responsible for refusing to talk further.
            if v != crate::protocol::PROTOCOL_VERSION {
                diag(&format!(
                    "host hello v{v} != voxm v{}",
                    crate::protocol::PROTOCOL_VERSION
                ));
            }
            None
        }
        Request::Shutdown => None,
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
        } => match service.index_workspace(workspace_id, root) {
            Ok(indexed) => Some(Response::IndexAck { id, indexed }),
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

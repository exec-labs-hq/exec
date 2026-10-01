//! Hook ingestion client binary (exec-memory-ingest).
//! Reads events from arguments or stdin, attempts socket submission, or writes to spool offline.

use chrono::Utc;
use std::io::Read;
use std::path::PathBuf;
use std::time::Duration;
use tokio::net::UnixStream;

use exec_memory_protocol::frames::{read_frame, write_frame};
use exec_memory_protocol::limits::INGEST_TIMEOUT_MS;
use exec_memory_protocol::requests::{MemoryOp, MemoryRequest};
use exec_memory_protocol::responses::{MemoryResponse, MemoryResult};
use exec_memory_protocol::types::RawIngestEvent;
use exec_memory_protocol::MEMORY_PROTOCOL_VERSION;
use exec_memoryd::config::MemoryConfig;
use exec_memoryd::ingest::envelope::IngestEventEnvelope;
use exec_memoryd::ingest::redact::{scrub_secrets, MAX_EVENT_BYTES};
use exec_memoryd::ingest::spool::SpoolManager;

#[tokio::main]
async fn main() {
    let mut harness_id = String::new();
    let mut event_kind = "tool_result".to_string();
    let mut session_id = format!("sess_{}", Utc::now().timestamp());
    let mut data_dir: Option<PathBuf> = None;
    let mut raw_content = String::new();

    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--harness" => {
                if let Some(v) = args.next() {
                    harness_id = v;
                }
            }
            "--event" => {
                if let Some(v) = args.next() {
                    event_kind = v;
                }
            }
            "--session" => {
                if let Some(v) = args.next() {
                    session_id = v;
                }
            }
            "--data-dir" => {
                if let Some(v) = args.next() {
                    data_dir = Some(PathBuf::from(v));
                }
            }
            "--content" => {
                if let Some(v) = args.next() {
                    raw_content = v;
                }
            }
            _ => {}
        }
    }

    if raw_content.is_empty() {
        let mut stdin_buf = Vec::new();
        let mut reader = std::io::stdin().lock().take((MAX_EVENT_BYTES + 1) as u64);
        if let Ok(bytes) = reader.read_to_end(&mut stdin_buf) {
            if bytes > MAX_EVENT_BYTES {
                raw_content = "Event content exceeded 1 MB and was omitted".into();
            } else if let Ok(content) = String::from_utf8(stdin_buf) {
                raw_content = content;
            }
        }
    }

    let normalized_harness = match exec_agent_sources::normalize_harness_id(&harness_id) {
        Some(h) => h.to_string(),
        None => {
            eprintln!("[exec-memory-ingest] Unknown harness '{harness_id}', skipping");
            std::process::exit(0);
        }
    };

    let resolved_data_dir = data_dir.unwrap_or_else(|| {
        let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
        PathBuf::from(home).join(".exec").join("memory")
    });
    let home = std::env::var("HOME").ok();
    let raw_content = scrub_secrets(&raw_content, home.as_deref(), None).content;

    let socket_path = MemoryConfig::new(resolved_data_dir.clone()).ingest_socket_path;
    let now = Utc::now().timestamp();
    let seq = 1;
    let logical_key = format!("{session_id}:{now}:{seq}");

    let raw_event = RawIngestEvent {
        logical_key: logical_key.clone(),
        sequence: seq,
        occurred_at: now,
        event_kind: event_kind.clone(),
        role: None,
        tool_name: None,
        visible_content: Some(raw_content.clone()),
        result_summary: None,
        outcome: None,
        metadata_json: None,
    };

    let req = MemoryRequest {
        version: MEMORY_PROTOCOL_VERSION,
        request_id: format!("ing_{}", uuid::Uuid::new_v4()),
        deadline_ms: INGEST_TIMEOUT_MS,
        op: MemoryOp::SubmitBatch {
            harness_id: normalized_harness.clone(),
            native_session_id: session_id.clone(),
            project_id: None,
            events: vec![raw_event],
        },
    };

    // Attempt direct socket delivery
    let delivered = try_deliver(&socket_path, &req).await;

    // Fallback: write to offline spool
    if !delivered {
        let spool_mgr = SpoolManager::new(resolved_data_dir.join("spool"));
        let envelope = IngestEventEnvelope {
            harness_id: normalized_harness,
            native_session_id: session_id,
            logical_key,
            event_kind,
            sequence: seq as i64,
            occurred_at: now,
            role: None,
            tool_name: None,
            content: Some(raw_content),
            result_summary: None,
            metadata: None,
            workspace_root: None,
            project_id: None,
            outcome: None,
        };
        if spool_mgr.write_spool(&[envelope]).is_err() {
            eprintln!("[exec-memory-ingest] Event could not be delivered or retained for retry");
            std::process::exit(1);
        }
    }

    std::process::exit(0);
}

async fn try_deliver(socket_path: &std::path::Path, request: &MemoryRequest) -> bool {
    tokio::time::timeout(Duration::from_millis(INGEST_TIMEOUT_MS), async {
        let Ok(mut stream) = UnixStream::connect(socket_path).await else {
            return false;
        };
        let Ok(bytes) = serde_json::to_vec(request) else {
            return false;
        };
        if write_frame(&mut stream, &bytes).await.is_err() {
            return false;
        }
        let Ok(bytes) = read_frame(&mut stream).await else {
            return false;
        };
        let Ok(response) = serde_json::from_slice::<MemoryResponse>(&bytes) else {
            return false;
        };
        response.request_id == request.request_id
            && matches!(
                response.result,
                Ok(MemoryResult::SubmitBatch { accepted, deduplicated })
                    if accepted.checked_add(deduplicated) == Some(1)
            )
    })
    .await
    .unwrap_or(false)
}

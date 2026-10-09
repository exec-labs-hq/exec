//! Background forwarder draining memory_ingest_outbox records into exec-memoryd.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use exec_domain::store::{MemoryOutboxRecord, Store, MEMORY_OUTBOX_COMPLETION_HINT};
use exec_memory_protocol::{MemoryOp, RawIngestEvent};

use super::client::MemoryManager;

const COMPLETION_HINT_TIMEOUT: Duration = Duration::from_secs(2);
const COMPLETION_HINT_MAX_PER_PASS: usize = 8;
const SCOPE_OBSERVATIONS_PER_PASS: usize = 4;

#[derive(Debug, PartialEq, Eq, Hash)]
struct OutboxBatchKey {
    harness_id: String,
    native_session_id: String,
    project_id: Option<String>,
}

#[derive(Default)]
struct OutboxBatch {
    events: Vec<RawIngestEvent>,
    ack_ids: Vec<String>,
}

pub async fn run_outbox_forwarder(
    store: Arc<Store>,
    manager: MemoryManager,
    shutdown: Arc<AtomicBool>,
) {
    let idle_delay = Duration::from_secs(2);
    let work_delay = Duration::from_millis(50);
    let mut repository_paths = HashMap::new();
    let mut pending_aliases = VecDeque::new();
    let mut scopes_loaded = false;

    while !shutdown.load(Ordering::Relaxed) {
        if !scopes_loaded {
            if let Ok(repositories) = store.memory_repository_scopes() {
                for repository in repositories {
                    if let Some(canonical) =
                        exec_memoryd::scope::resolve_memory_scope(&repository.path)
                    {
                        let display_name = if repository.deleted {
                            "Unnamed project".to_string()
                        } else {
                            exec_memoryd::projects::display_name_from_workspace(Some(
                                &repository.path,
                            ))
                        };
                        pending_aliases.push_back((
                            repository.legacy_id.clone(),
                            canonical,
                            display_name,
                            exec_memoryd::scope::checkout_root_for_path(std::path::Path::new(
                                &repository.path,
                            ))
                            .map(|root| root.to_string_lossy().into_owned()),
                        ));
                    }
                    repository_paths.insert(repository.legacy_id, repository.path);
                }
                scopes_loaded = true;
            }
        }
        if !scopes_loaded {
            // Legacy UUIDs cannot be forwarded safely until their paths are known.
            tokio::time::sleep(idle_delay).await;
            continue;
        }
        for _ in 0..SCOPE_OBSERVATIONS_PER_PASS {
            let Some((legacy_id, canonical, display_name, root_path)) = pending_aliases.front()
            else {
                break;
            };
            let result = manager
                .query_client()
                .execute_with_timeout(
                    MemoryOp::ObserveProject {
                        project_id: canonical.clone(),
                        display_name: display_name.clone(),
                        legacy_scope_id: Some(legacy_id.clone()),
                        root_path: root_path.clone(),
                    },
                    COMPLETION_HINT_TIMEOUT,
                )
                .await;
            match result {
                Ok(_) | Err(exec_memory_protocol::MemoryProtocolError::InvalidRequest(_)) => {
                    pending_aliases.pop_front();
                }
                Err(_) => break,
            }
        }
        let records = match store.fetch_memory_outbox(50) {
            Ok(r) => r,
            Err(_) => {
                tokio::time::sleep(idle_delay).await;
                continue;
            }
        };

        if records.is_empty() {
            tokio::time::sleep(idle_delay).await;
            continue;
        }

        // Group by (harness_id, native_session_id, project_id)
        let mut batches: HashMap<OutboxBatchKey, OutboxBatch> = HashMap::new();
        let mut completion_hints = Vec::new();

        for mut record in records {
            if let Some(path) = record
                .project_id
                .as_ref()
                .and_then(|id| repository_paths.get(id))
            {
                record.project_id = Some(path.clone());
            }
            if record.event_kind == MEMORY_OUTBOX_COMPLETION_HINT {
                let Some(op) = completion_hint_op(&record) else {
                    let _ = store.acknowledge_memory_outbox(&[record.id]);
                    continue;
                };
                completion_hints.push((record.id, op));
                continue;
            }
            let event: RawIngestEvent = match serde_json::from_str(&record.payload_json) {
                Ok(ev) => ev,
                Err(_) => {
                    // Skip malformed record and acknowledge it to avoid deadlock
                    let _ = store.acknowledge_memory_outbox(&[record.id]);
                    continue;
                }
            };
            let key = OutboxBatchKey {
                harness_id: record.harness_id,
                native_session_id: record.native_session_id,
                project_id: record.project_id,
            };
            let entry = batches.entry(key).or_default();
            entry.events.push(event);
            entry.ack_ids.push(record.id);
        }

        let mut had_success = false;
        let mut batch_failed = false;
        for (key, batch) in batches {
            if shutdown.load(Ordering::Relaxed) {
                break;
            }
            let op = MemoryOp::SubmitBatch {
                harness_id: key.harness_id,
                native_session_id: key.native_session_id,
                project_id: key.project_id,
                events: batch.events,
            };
            match manager.ingest(op).await {
                Ok(_) => {
                    let _ = store.acknowledge_memory_outbox(&batch.ack_ids);
                    had_success = true;
                }
                Err(_) => {
                    // Leave in outbox for retry on next loop
                    batch_failed = true;
                }
            }
        }
        // A completion hint only matches a trajectory after its event batch commits.
        // Do not acknowledge hints while any batch in this pass still needs replay.
        if !batch_failed {
            for (id, op) in completion_hints
                .into_iter()
                .take(COMPLETION_HINT_MAX_PER_PASS)
            {
                if shutdown.load(Ordering::Relaxed) {
                    break;
                }
                if tokio::time::timeout(
                    COMPLETION_HINT_TIMEOUT,
                    manager
                        .query_client()
                        .execute_with_timeout(op, COMPLETION_HINT_TIMEOUT),
                )
                .await
                .is_ok_and(|result| result.is_ok())
                {
                    let _ = store.acknowledge_memory_outbox(&[id]);
                    had_success = true;
                }
            }
        }

        if had_success {
            tokio::time::sleep(work_delay).await;
        } else {
            tokio::time::sleep(idle_delay).await;
        }
    }
}

fn completion_hint_op(record: &MemoryOutboxRecord) -> Option<MemoryOp> {
    let native_session_id = record.native_session_id.trim();
    if native_session_id.is_empty() {
        return None;
    }
    let project_id = record
        .project_id
        .as_deref()
        .filter(|project_id| !project_id.trim().is_empty())?;
    let project_id = exec_memoryd::scope::resolve_memory_scope(project_id)
        .unwrap_or_else(|| project_id.to_string());
    Some(MemoryOp::MarkCompleted {
        harness_id: record.harness_id.clone(),
        native_session_id: Some(native_session_id.to_string()),
        project_id: Some(project_id),
        at_ms: record.enqueued_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn completion_hint_from_a_repository_path_uses_the_canonical_scope() {
        let temporary = tempfile::tempdir().unwrap();
        std::fs::create_dir(temporary.path().join(".git")).unwrap();
        let path = temporary.path().to_string_lossy().into_owned();
        let canonical = exec_memoryd::scope::resolve_memory_scope(&path).unwrap();
        let record = MemoryOutboxRecord {
            id: "hint".into(),
            harness_id: "codex".into(),
            native_session_id: "session".into(),
            project_id: Some(path),
            event_kind: MEMORY_OUTBOX_COMPLETION_HINT.into(),
            payload_json: "{}".into(),
            enqueued_at: 1000,
            status: "pending".into(),
        };
        assert!(matches!(
            completion_hint_op(&record),
            Some(MemoryOp::MarkCompleted { project_id: Some(project_id), .. }) if project_id == canonical
        ));
    }

    #[test]
    fn completion_record_preserves_vendor_and_project_identity() {
        let record = MemoryOutboxRecord {
            id: "outbox:completion:event-1".into(),
            harness_id: "codex".into(),
            native_session_id: "native-session-1".into(),
            project_id: Some("project-1".into()),
            event_kind: MEMORY_OUTBOX_COMPLETION_HINT.into(),
            payload_json: "{}".into(),
            enqueued_at: 1_000,
            status: "pending".into(),
        };

        assert!(matches!(
            completion_hint_op(&record),
            Some(MemoryOp::MarkCompleted {
                harness_id,
                native_session_id: Some(native_session_id),
                project_id: Some(project_id),
                at_ms: 1_000,
            }) if harness_id == "codex" && native_session_id == "native-session-1" && project_id == "project-1"
        ));
    }

    #[test]
    fn malformed_completion_record_is_not_routed_broadly() {
        let record = MemoryOutboxRecord {
            id: "outbox:completion:event-1".into(),
            harness_id: "codex".into(),
            native_session_id: "".into(),
            project_id: Some("project-1".into()),
            event_kind: MEMORY_OUTBOX_COMPLETION_HINT.into(),
            payload_json: "{}".into(),
            enqueued_at: 1_000,
            status: "pending".into(),
        };

        assert!(completion_hint_op(&record).is_none());
    }
}

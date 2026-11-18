//! Reconcile a single source historical session store incrementally.

mod content;

use chrono::Utc;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use crate::db::queries_source::{
    get_source_by_id, get_source_cursor, save_source_cursor, update_source_status,
};
use crate::db::queries_trajectory::update_trajectory_outcome;
use crate::db::DbHandle;
use crate::ingest::envelope::IngestEventEnvelope;
use crate::ingest::pipeline::ingest_single_event;
use content::map_event_content;
use exec_agent_sources::{NormalizedTrajectory, SourceError};
use exec_memory_protocol::errors::MemoryProtocolError;

pub async fn run_reconcile_source<F>(
    db: Arc<DbHandle>,
    source_id: &str,
    home_dir: &Path,
    cancelled: Arc<AtomicBool>,
    on_progress: F,
) -> Result<usize, MemoryProtocolError>
where
    F: Fn(usize, Option<usize>) + Send + Sync + 'static,
{
    let sid = source_id.to_string();
    let source = db
        .with_read(move |conn| get_source_by_id(conn, &sid))
        .await?;

    if !source.enabled {
        return Ok(0);
    }
    let content_level = source.content_level;

    let Some(adapter) = exec_agent_sources::adapter_for(&source.harness_id) else {
        // A job queued before the agent was retired: retire the source instead
        // of failing it again on every sync.
        let sid = source_id.to_string();
        db.with_write_quiet(move |conn| crate::queue::job::retire_adapterless_source(conn, &sid))
            .await?;
        return Ok(0);
    };

    let root = match adapter.detect(home_dir) {
        Some(r) => r,
        None => {
            let now = Utc::now().timestamp();
            let sid_c = source_id.to_string();
            db.with_write_quiet(move |conn| {
                update_source_status(
                    conn,
                    &sid_c,
                    "idle",
                    Some(now),
                    None,
                    "unavailable",
                    Some("root_missing"),
                    Some(0),
                    None,
                    None,
                    Some(now),
                )
            })
            .await?;
            return Ok(0);
        }
    };

    let sid_c = source_id.to_string();
    let cursor = db
        .with_read(move |conn| get_source_cursor(conn, &sid_c))
        .await?;

    let hid_check = source.harness_id.clone();
    let has_events: bool = db
        .with_read(move |conn| {
            let count: i64 = conn
                .query_row(
                    "SELECT COUNT(te.id)
                     FROM trajectory_events te
                     JOIN trajectories t ON te.trajectory_id = t.id
                     WHERE t.harness_id = ?1",
                    rusqlite::params![hid_check],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            Ok(count > 0)
        })
        .await?;

    let cursor = if !has_events { None } else { cursor };

    let (tx, mut rx) = tokio::sync::mpsc::channel::<NormalizedTrajectory>(32);
    let root_task = root.clone();
    let cur_task = cursor.clone();
    let canc_task = cancelled.clone();

    let scan_task = tokio::task::spawn_blocking(move || {
        adapter.scan_streaming(&root_task, cur_task.as_ref(), &canc_task, &mut |traj| {
            if canc_task.load(Ordering::SeqCst) {
                return Err(SourceError::ScanAborted("sync cancelled".into()));
            }
            tx.blocking_send(traj)
                .map_err(|_| SourceError::ScanAborted("receiver closed".into()))
        })
    });

    let mut total_trajectories = 0;
    let mut total_imported = 0;
    let home_clone = home_dir.to_string_lossy().to_string();
    let mut slice_start = Instant::now();

    while let Some(traj) = rx.recv().await {
        if cancelled.load(Ordering::SeqCst) {
            rx.close();
            break;
        }

        total_trajectories += 1;
        let session_id = traj.native_session_id.clone();
        let hid = traj.harness_id.clone();
        let events = traj.events;
        let home_str = home_clone.clone();
        let proj_hint = traj
            .project_hint
            .as_deref()
            .and_then(crate::scope::resolve_memory_scope)
            .or_else(|| {
                traj.workspace_paths
                    .iter()
                    .find_map(|p| crate::scope::resolve_memory_scope(p))
            });
        let workspace_root = traj
            .workspace_paths
            .iter()
            .find_map(|path| crate::scope::checkout_root_for_path(Path::new(path)))
            .or_else(|| {
                traj.project_hint
                    .as_deref()
                    .and_then(|path| crate::scope::checkout_root_for_path(Path::new(path)))
            })
            .map(|path| path.to_string_lossy().into_owned());
        if let (Some(project_id), Some(root)) = (proj_hint.clone(), workspace_root.clone()) {
            db.with_write_quiet(move |conn| {
                crate::projects::upsert_project(
                    conn,
                    &project_id,
                    &crate::projects::display_name_from_workspace(Some(&root)),
                )?;
                crate::projects::register_project_root(conn, &project_id, &root)
            })
            .await?;
        }
        let traj_outcome = traj.outcome.clone();
        let traj_ended_at = traj.ended_at.unwrap_or(traj.started_at);

        let content_lvl = content_level;

        // Bounded event ingestion in chunks of MAX_SCAN_BATCH_SIZE
        for chunk in events.chunks(exec_agent_sources::limits::MAX_SCAN_BATCH_SIZE) {
            if cancelled.load(Ordering::SeqCst) {
                break;
            }

            let chunk_vec = chunk.to_vec();
            let h_id = hid.clone();
            let s_id = session_id.clone();
            let h_str = home_str.clone();
            let p_hint = proj_hint.clone();
            let workspace = workspace_root.clone();
            let t_outcome = traj_outcome.clone();

            let canc = cancelled.clone();
            let imported_in_chunk = db
                .with_write_quiet(move |conn| {
                    if canc.load(Ordering::SeqCst) {
                        return Ok(0);
                    }
                    let mut count = 0;

                    for ev in chunk_vec {
                        let (content, result_summary, metadata) = map_event_content(&ev, content_lvl);
                        let envelope = IngestEventEnvelope {
                            harness_id: h_id.clone(),
                            native_session_id: s_id.clone(),
                            logical_key: ev.logical_key,
                            event_kind: ev.event_kind,
                            sequence: ev.sequence as i64,
                            occurred_at: ev.occurred_at,
                            role: ev.role,
                            tool_name: ev.tool_name,
                            content,
                            result_summary,
                            metadata,
                            workspace_root: workspace.clone(),
                            project_id: p_hint.clone(),
                            outcome: ev.outcome,
                        };

                        if let Some(_event_id) = ingest_single_event(conn, &envelope, Some(&h_str), "user")? {
                            count += 1;
                        }
                    }

                    // Propagate trajectory-level outcome if known and not yet updated
                    if t_outcome != "unknown" {
                        let tid_opt: Result<Option<String>, rusqlite::Error> = conn.query_row(
                            "SELECT id FROM trajectories WHERE harness_id = ?1 AND native_session_id = ?2",
                            rusqlite::params![h_id, s_id],
                            |r| r.get(0),
                        );
                        if let Ok(Some(tid)) = tid_opt {
                            let _ = update_trajectory_outcome(conn, &tid, &t_outcome, traj_ended_at);
                        }
                    }

                    Ok(count)
                })
                .await?;

            total_imported += imported_in_chunk;

            // Cooperative scheduling: yield to event loop if timeslice elapsed
            if slice_start.elapsed().as_millis()
                >= exec_agent_sources::limits::SCAN_TIMESLICE_MS as u128
            {
                tokio::task::yield_now().await;
                slice_start = Instant::now();
            }
        }

        on_progress(total_trajectories, None);
    }

    if cancelled.load(Ordering::SeqCst) {
        rx.close();
        let _ = scan_task.await;
        return Ok(total_imported);
    }

    let new_cursor = match scan_task.await {
        Ok(Ok(c)) => c,
        Ok(Err(e)) => return Err(MemoryProtocolError::Internal(e.to_string())),
        Err(e) => return Err(MemoryProtocolError::Internal(e.to_string())),
    };

    // Atomically commit new cursor and real source metrics
    let sid_c = source_id.to_string();
    let harness_id = source.harness_id.clone();
    let now = Utc::now().timestamp();

    db.with_write_quiet(move |conn| {
        if let Some(ref cur) = new_cursor {
            save_source_cursor(conn, &sid_c, cur)?;
        }

        // Query actual calculated stored bytes and event counts for truthful reporting
        let (stored_bytes, imported_count): (i64, i64) = conn
            .query_row(
                "SELECT COALESCE(SUM(COALESCE(LENGTH(content_redacted), 0) + LENGTH(content_hash)), 0),
                    COUNT(te.id)
             FROM trajectory_events te
             JOIN trajectories t ON te.trajectory_id = t.id
             WHERE t.harness_id = ?1",
                rusqlite::params![harness_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

        let discovered_count = match &new_cursor {
            Some(exec_agent_sources::SourceCursor::MultiFileManifest { checkpoints, .. }) => {
                checkpoints.len() as i64
            }
            _ => total_trajectories as i64,
        };

        let (status, diag) = if imported_count > 0 {
            ("healthy", None)
        } else if discovered_count == 0 {
            ("idle", None)
        } else {
            ("degraded", Some("no_events_extracted"))
        };

        update_source_status(
            conn,
            &sid_c,
            status,
            Some(now),
            if imported_count > 0 { Some(now) } else { None },
            "complete",
            diag,
            Some(discovered_count),
            Some(imported_count),
            Some(stored_bytes),
            Some(now),
        )?;
        Ok(())
    })
    .await?;

    Ok(total_imported)
}

//! Background scheduler discovering and updating agent sources.

use chrono::Utc;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::time::{sleep, Duration};

use exec_memory_protocol::errors::MemoryProtocolError;

use crate::db::queries_source::{update_source_status, upsert_source};
use crate::db::DbHandle;
use crate::queue::store::enqueue_reconcile;
use crate::shutdown::ShutdownSignal;

pub async fn run_source_scanner(
    db: Arc<DbHandle>,
    home_dir: Option<String>,
    mut shutdown: ShutdownSignal,
) {
    let home_path = home_dir.map(PathBuf::from).unwrap_or_else(|| {
        std::env::var("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."))
    });

    loop {
        if scan_all_sources(&db, &home_path).await.is_err() {
            tracing::warn!(target: "exec-memoryd", "source scan failed");
        }

        tokio::select! {
            _ = shutdown.recv() => {
                break;
            }
            _ = sleep(Duration::from_secs(60)) => {}
        }
    }
}

pub async fn scan_all_sources(db: &Arc<DbHandle>, home: &Path) -> Result<(), MemoryProtocolError> {
    let now = Utc::now().timestamp();
    scan_all_sources_at(db, home, now).await
}

pub async fn scan_all_sources_at(
    db: &Arc<DbHandle>,
    home: &Path,
    now: i64,
) -> Result<(), MemoryProtocolError> {
    let adapters = exec_agent_sources::all_adapters();

    for adapter in adapters {
        let harness_id = adapter.harness_id();
        let detected = adapter.detect(home);
        let root_fingerprint = format!("harness_{harness_id}");

        db.with_write(move |conn| {
            let id = upsert_source(
                conn,
                harness_id,
                "local_filesystem",
                &root_fingerprint,
                true,
                "tools_and_output",
            )?;

            let (enabled, last_attempt_at, status): (bool, Option<i64>, Option<String>) = conn
                .query_row(
                    "SELECT s.enabled, st.last_attempt_at, st.status
                     FROM sources s
                     LEFT JOIN source_status st ON s.id = st.source_id
                     WHERE s.id = ?1",
                    rusqlite::params![id],
                    |r| {
                        let en: i64 = r.get(0)?;
                        let att: Option<i64> = r.get(1)?;
                        let st: Option<String> = r.get(2)?;
                        Ok((en == 1, att, st))
                    },
                )
                .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

            if detected.is_some() {
                let existing_success = status.as_deref() == Some("healthy");
                let should_sync = enabled
                    && (last_attempt_at.is_none()
                        || now.saturating_sub(last_attempt_at.unwrap_or(0)) >= 900);

                let sync_reason = if last_attempt_at.is_none() {
                    "automatic_startup_sync"
                } else {
                    "periodic_background_sync"
                };

                let attempt_to_record = if should_sync { Some(now) } else { None };

                update_source_status(
                    conn,
                    &id,
                    if existing_success { "healthy" } else { "idle" },
                    attempt_to_record,
                    None,
                    "complete",
                    None,
                    None,
                    None,
                    None,
                    Some(now),
                )?;

                if should_sync {
                    enqueue_reconcile(conn, &id, sync_reason, 10)?;
                }
            } else {
                update_source_status(
                    conn,
                    &id,
                    "unavailable",
                    None,
                    None,
                    "unavailable",
                    Some("root_missing"),
                    Some(0),
                    None,
                    None,
                    Some(now),
                )?;
            }

            Ok(id)
        })
        .await?;
    }

    Ok(())
}

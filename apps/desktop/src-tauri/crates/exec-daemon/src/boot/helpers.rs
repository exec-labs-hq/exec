//! Boot path and runtime helpers extracted from `boot.rs` to keep modules concise.

use std::path::{Path, PathBuf};

use std::sync::Arc;

use exec_domain::event_sink::EventSink;
use exec_domain::harness_host::runtime::{
    HarnessHostRuntime, HarnessRuntimeCapabilities, HarnessSecrets,
};
use exec_domain::orchestration::skills::publish_first_use;
use exec_domain::store::Store;

use crate::capabilities::{DaemonHarnessSecrets, DaemonRequestDiagnostics, QaHarnessSecrets};

use crate::services::Services;
/// Isolated worktrees a crash left behind: those of workers that ended, and folders no worker owns.
pub(super) fn remove_stray_worktrees(services: &Services) {
    if let Err(error) = services.swarm.reap_worktrees(services.now_ms()) {
        tracing::warn!(target: "execd", code = %error.code, "stray worktree removal skipped");
    }
    match services.store.orchestration_runs_with_worktrees() {
        Ok(live) => {
            if exec_domain::orchestration::worktree_swarm::sweep_orphaned_rsi_dirs(
                &services.visible_roots,
                &live,
            )
            .is_err()
            {
                tracing::warn!(target: "execd", "stray worktree sweep skipped");
            }
        }
        Err(_) => tracing::warn!(target: "execd", "stray worktree sweep skipped"),
    }
}

pub(super) fn build_background_runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .thread_name("execd-loops")
        .build()
        .expect("build background runtime")
}

/// Development and packaged evidence stay apart, matching the desktop recorder.
pub(super) fn diagnostic_channel() -> &'static str {
    if cfg!(debug_assertions) {
        "development"
    } else {
        "packaged"
    }
}

/// Bounded runtime event segments live beside the desktop's own diagnostics.
pub(super) fn harness_diagnostics_directory(data_root: &Path, channel: &str) -> PathBuf {
    data_root.join("diagnostics").join(channel).join("events")
}

pub(super) fn boxed(message: String) -> Box<dyn std::error::Error> {
    Box::<dyn std::error::Error>::from(message)
}

pub(super) fn build_harness_runtime(
    config: &super::DaemonBootConfig,
    store: Arc<Store>,
    artifact_root: PathBuf,
    events: Arc<dyn EventSink>,
    canvas_grants: Arc<crate::mcp::CanvasGrants>,
) -> (Arc<dyn HarnessSecrets>, Arc<HarnessHostRuntime>) {
    let channel = diagnostic_channel();
    let secrets: Arc<dyn HarnessSecrets> = if config.isolated_qa {
        Arc::new(QaHarnessSecrets)
    } else {
        Arc::new(DaemonHarnessSecrets::new(&config.data_root))
    };
    let harness = Arc::new(HarnessHostRuntime::with_capabilities(
        store,
        artifact_root,
        Some(harness_diagnostics_directory(&config.data_root, channel)),
        channel.to_owned(),
        HarnessRuntimeCapabilities {
            events,
            secrets: secrets.clone(),
            request_diagnostics: Arc::new(DaemonRequestDiagnostics),
            canvas_mcp: canvas_grants.clone(),
        },
    ));
    harness.set_home_root(config.home_root.clone());
    let _ = canvas_grants.bind_runtime(Arc::downgrade(&harness));
    (secrets, harness)
}

pub(super) fn publish_home_skills(store: &Store, home: &Path, now: i64) {
    if let Err(error) = std::fs::create_dir_all(home) {
        tracing::warn!(target: "execd", kind = ?error.kind(), "skill publication home skipped");
    } else {
        publish_first_use(store, home, now);
    }
}

pub(super) fn open_preflighted_store(
    data_root: &Path,
    now: i64,
) -> Result<Arc<Store>, Box<dyn std::error::Error>> {
    let db_path = data_root.join("exec.db");
    crate::boot_status::clear(data_root);
    if let Err(error) = exec_domain::store::migrations::preflight(&db_path) {
        if let Some(status) = crate::boot_status::from_preflight(&error) {
            crate::boot_status::write(data_root, &status);
        }
        return Err(boxed(error.to_string()));
    }
    if exec_domain::store::migrations::requires_pre_v39_backup(&db_path)
        .map_err(|e| boxed(e.to_string()))?
    {
        let roots = exec_domain::store::migrations::legacy_worktree_paths(&db_path)
            .map_err(|e| boxed(e.to_string()))?;
        exec_domain::store::backup::create_pre_v39_backup(
            &db_path,
            &data_root.join("exec.db.pre-v39"),
            &data_root.join(".exec.pre-v39.tar"),
            &roots,
        )
        .map_err(boxed)?;
    }
    let store = Arc::new(Store::open_after_preflight(&db_path).map_err(boxed)?);
    if store.recover_interrupted_archives().is_err() {
        tracing::warn!(target: "execd", "interrupted archive recovery skipped");
    }
    store.close_all_external_sessions(now).map_err(boxed)?;
    if store.orchestration_reconcile(now).is_err() {
        tracing::warn!(target: "execd", "startup swarm reconciliation skipped");
    }
    if store.reconcile_orchestration_on_startup(now).is_err() {
        tracing::warn!(target: "execd", "startup orchestration reconciliation skipped");
    }
    Ok(store)
}

#[cfg(test)]
mod tests {
    use super::harness_diagnostics_directory;

    #[test]
    fn harness_diagnostics_are_kept_under_the_data_root() {
        let root = std::path::Path::new("/data/com.exec.app");
        assert_eq!(
            harness_diagnostics_directory(root, "development"),
            root.join("diagnostics/development/events")
        );
    }

    #[test]
    fn boot_with_config_succeeds_from_non_tokio_os_thread() {
        let joined = std::thread::spawn(|| {
            let dir = tempfile::tempdir().expect("tempdir");
            let mut cfg = crate::boot::DaemonBootConfig::temporary(dir.path());
            cfg.headless_runner = true;
            let daemon = crate::boot::boot_with_config(&cfg).expect("boot from plain OS thread");
            crate::transport::connection::drain(
                &daemon.services,
                daemon.background,
                daemon.loop_engine,
                daemon.shutdown_owner,
            );
        })
        .join();
        assert!(joined.is_ok());
    }
}

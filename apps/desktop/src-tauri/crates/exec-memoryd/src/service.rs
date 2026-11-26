//! Daemon orchestrator coordinating listeners, background tasks, and shutdown.

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::types::ServiceHealth;
use std::sync::Arc;

use crate::config::MemoryDaemonConfig;
use crate::curation::CurationGates;
use crate::db::{run_migrations, DbHandle};
use crate::health::HealthTracker;
use crate::ingest::replay::{replay_once, run_replay_worker};
use crate::ingest::spool::SpoolManager;
use crate::server::{run_ingest_server, run_query_server_with_runtime_gates};
use crate::shutdown::ShutdownCoordinator;
use crate::sources::run_source_scanner;

pub struct MemoryService {
    config: MemoryDaemonConfig,
    health: Arc<HealthTracker>,
    shutdown: ShutdownCoordinator,
}

impl MemoryService {
    pub fn new(config: MemoryDaemonConfig) -> Self {
        let health = Arc::new(HealthTracker::new().with_owner_token(config.owner_token.clone()));
        Self {
            config,
            health,
            shutdown: ShutdownCoordinator::new(),
        }
    }

    pub fn shutdown_coordinator(&self) -> &ShutdownCoordinator {
        &self.shutdown
    }

    pub async fn run(self) -> Result<(), MemoryProtocolError> {
        let ownership = Arc::new(crate::ownership::MemoryOwnership::acquire(
            &self.config.data_dir,
            &self.config.notes_root,
        )?);
        self.config.ensure_directories()?;
        let parent_task = if self.config.parent_lifetime_stdin {
            let shutdown = self.shutdown.clone();
            Some(tokio::spawn(async move {
                if let Err(error) = crate::parent_lifetime::watch(shutdown.clone()).await {
                    tracing::warn!(target: "exec-memoryd", "parent lifetime watch failed");
                    let _ = error;
                    shutdown.shutdown();
                }
            }))
        } else {
            None
        };

        crate::socket_ownership::ensure_no_live_listener(&self.config.query_socket_path).await?;
        crate::socket_ownership::ensure_no_live_listener(&self.config.ingest_socket_path).await?;
        ownership.revalidate()?;
        // 1. Open database connection and run forward migrations
        let db = Arc::new(DbHandle::open(&self.config.db_path)?.with_ownership(ownership));
        db.with_write(|c| {
            run_migrations(c).map_err(|e| MemoryProtocolError::Internal(e.to_string()))
        })
        .await?;
        let notes_root = self.config.notes_root.clone();
        let recovery = self.config.recovery_dir.clone();
        db.with_write(move |conn| crate::db::note_runtime::configure(conn, &notes_root, &recovery))
            .await?;
        // Recovery is installed here at cutover, before replay or any readiness.
        db.with_write(crate::db::write_operations::recover_pending)
            .await?;
        // Retired-storage removal is housekeeping: a stubborn entry is retried on the next
        // start and must never keep memory from serving.
        let data_dir = self.config.data_dir.clone();
        match tokio::task::spawn_blocking(move || crate::legacy_cleanup::cleanup(&data_dir)).await {
            Ok(Ok(())) => {}
            Ok(Err(error)) => {
                let _ = error;
                tracing::warn!(target: "exec-memoryd", "legacy storage cleanup deferred")
            }
            Err(error) => {
                let _ = error;
                tracing::warn!(target: "exec-memoryd", "legacy storage cleanup stopped")
            }
        }
        if self.shutdown.is_triggered() {
            return Ok(());
        }
        db.with_write(|conn| crate::judge::cache::prune_startup(conn))
            .await?;
        let judge_gates = Arc::new(crate::judge::gates::Gates::default());
        let curation_gates = Arc::new(CurationGates::default());

        // 2. Replay pre-existing offline hook submissions before reporting ready.
        let spool_mgr = SpoolManager::new(self.config.spool_dir.clone());
        replay_once(&db, &spool_mgr, self.config.home_dir_string().as_deref()).await?;

        self.health.set(ServiceHealth::Ready);

        // 3. Spawn Query Server
        let mut q_task = {
            let socket_path = self.config.query_socket_path.clone();
            let db_c = db.clone();
            let health_c = self.health.clone();
            let gates_c = judge_gates.clone();
            let curation_gates_c = curation_gates.clone();
            let sig = self.shutdown.subscribe();
            tokio::spawn(async move {
                if let Err(e) = run_query_server_with_runtime_gates(
                    &socket_path,
                    db_c,
                    health_c,
                    gates_c,
                    curation_gates_c,
                    sig,
                )
                .await
                {
                    let _ = e;
                    tracing::warn!(target: "exec-memoryd", "query server failed");
                }
            })
        };

        // 4. Spawn Ingest Server
        let mut ing_task = {
            let socket_path = self.config.ingest_socket_path.clone();
            let db_c = db.clone();
            let home_str = self.config.home_dir_string();
            let sig = self.shutdown.subscribe();
            tokio::spawn(async move {
                if let Err(e) = run_ingest_server(&socket_path, db_c, home_str, sig).await {
                    let _ = e;
                    tracing::warn!(target: "exec-memoryd", "ingest server failed");
                }
            })
        };

        // 5. Spawn Background Source Scanner
        let mut scan_task = {
            let db_c = db.clone();
            let home_str = self.config.home_dir_string();
            let sig = self.shutdown.subscribe();
            tokio::spawn(async move {
                run_source_scanner(db_c, home_str, sig).await;
            })
        };

        let mut curation_task = {
            let db_c = db.clone();
            let sig = self.shutdown.subscribe();
            tokio::spawn(async move {
                crate::curation::run_sweeper(db_c, sig).await;
            })
        };

        let mut spool_task = {
            let db_c = db.clone();
            let spool = spool_mgr;
            let home_str = self.config.home_dir_string();
            let sig = self.shutdown.subscribe();
            tokio::spawn(async move { run_replay_worker(db_c, spool, home_str, sig).await })
        };

        // The external trajectory index builds in the background and only when switched on.
        let search_task = {
            let db_c = db.clone();
            let build = crate::switch::enabled(crate::switch::TRAJECTORY_SEARCH);
            let cutover = build && crate::switch::enabled(crate::switch::TRAJECTORY_SEARCH_CUTOVER);
            let sig = self.shutdown.subscribe();
            tokio::spawn(async move {
                crate::db::trajectory_search::run_build_task(db_c, build, cutover, sig).await;
            })
        };

        // 6. Spawn Background Queue Worker
        let mut worker_task = {
            let db_c = db.clone();
            let home_path = self.config.home_dir.clone().unwrap_or_else(|| {
                std::env::var("HOME")
                    .map(std::path::PathBuf::from)
                    .unwrap_or_else(|_| std::path::PathBuf::from("."))
            });
            let sig = self.shutdown.subscribe();
            tokio::spawn(async move {
                crate::queue::run_queue_worker(db_c, home_path, sig).await;
            })
        };

        // Wait for shutdown or tasks
        let mut main_sig = self.shutdown.subscribe();
        tokio::select! {
            _ = main_sig.recv() => {
                tracing::info!(target: "exec-memoryd", "shutdown signal received");
            }
            _ = &mut q_task => {}
            _ = &mut ing_task => {}
            _ = &mut scan_task => {}
            _ = &mut curation_task => {}
            _ = &mut spool_task => {}
            _ = &mut worker_task => {}
        }

        self.shutdown.shutdown();
        // Refuse new database work now, let a commit that is about to land finish, then interrupt
        // anything still running, so a stalled query cannot hold the process open.
        let draining = db.clone();
        let _ = tokio::task::spawn_blocking(move || {
            draining.quiesce_gracefully(
                std::time::Duration::from_millis(600),
                std::time::Duration::from_millis(1500),
            )
        })
        .await;
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
        for mut task in [
            q_task,
            ing_task,
            scan_task,
            curation_task,
            spool_task,
            worker_task,
            search_task,
        ] {
            if !task.is_finished() && tokio::time::timeout_at(deadline, &mut task).await.is_err() {
                task.abort();
                let _ = task.await;
            }
        }
        if let Some(task) = parent_task {
            task.abort();
            let _ = task.await;
        }
        Ok(())
    }
}

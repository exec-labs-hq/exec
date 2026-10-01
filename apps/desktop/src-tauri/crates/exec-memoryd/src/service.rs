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
        Self {
            config,
            health: Arc::new(HealthTracker::new()),
            shutdown: ShutdownCoordinator::new(),
        }
    }

    pub fn shutdown_coordinator(&self) -> &ShutdownCoordinator {
        &self.shutdown
    }

    pub async fn run(self) -> Result<(), MemoryProtocolError> {
        self.config.ensure_directories()?;

        // 1. Open database connection and run forward migrations
        let db = Arc::new(DbHandle::open(&self.config.db_path)?);
        db.with_write(|c| {
            run_migrations(c).map_err(|e| MemoryProtocolError::Internal(e.to_string()))
        })
        .await?;
        db.with_write(|conn| crate::judge::cache::prune_startup(conn))
            .await?;
        let judge_gates = Arc::new(crate::judge::gates::Gates::default());
        let curation_gates = Arc::new(CurationGates::default());

        // 2. Replay pre-existing offline hook submissions before reporting ready.
        let spool_mgr = SpoolManager::new(self.config.spool_dir.clone());
        replay_once(&db, &spool_mgr, self.config.home_dir_string().as_deref()).await?;

        self.health.set(ServiceHealth::Ready);

        // 3. Spawn Query Server
        let q_task = {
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
                    eprintln!("[exec-memoryd] Query server failed: {e}");
                }
            })
        };

        // 4. Spawn Ingest Server
        let ing_task = {
            let socket_path = self.config.ingest_socket_path.clone();
            let db_c = db.clone();
            let home_str = self.config.home_dir_string();
            let sig = self.shutdown.subscribe();
            tokio::spawn(async move {
                if let Err(e) = run_ingest_server(&socket_path, db_c, home_str, sig).await {
                    eprintln!("[exec-memoryd] Ingest server failed: {e}");
                }
            })
        };

        // 5. Spawn Background Source Scanner
        let scan_task = {
            let db_c = db.clone();
            let home_str = self.config.home_dir_string();
            let sig = self.shutdown.subscribe();
            tokio::spawn(async move {
                run_source_scanner(db_c, home_str, sig).await;
            })
        };

        let curation_task = {
            let db_c = db.clone();
            let sig = self.shutdown.subscribe();
            tokio::spawn(async move {
                crate::curation::run_sweeper(db_c, sig).await;
            })
        };

        let spool_task = {
            let db_c = db.clone();
            let spool = spool_mgr;
            let home_str = self.config.home_dir_string();
            let sig = self.shutdown.subscribe();
            tokio::spawn(async move { run_replay_worker(db_c, spool, home_str, sig).await })
        };

        // 6. Spawn Background Queue Worker
        let worker_task = {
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
                println!("[exec-memoryd] Shutdown signal received, exiting gracefully...");
            }
            _ = q_task => {}
            _ = ing_task => {}
            _ = scan_task => {}
            _ = curation_task => {}
            _ = spool_task => {}
            _ = worker_task => {}
        }

        Ok(())
    }
}

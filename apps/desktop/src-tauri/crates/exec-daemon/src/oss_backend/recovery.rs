//! Readiness-driven replacement and ordered shutdown for the private backend.

use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use tokio::{process::Child, sync::watch, task::JoinHandle, time::Instant};

use super::api::{spawn_and_wait_api, terminate_child, withdraw_endpoint, ApiLaunchSpec};
use super::backup_dump::write_logical_backup;
use super::postgres::spawn_and_wait_postgres;
use super::PG_STOP_GRACE;

const MIN_BACKOFF: Duration = Duration::from_millis(250);
const MAX_BACKOFF: Duration = Duration::from_secs(10);
const HEALTHY_UPTIME_RESET: Duration = Duration::from_secs(30);
const MAX_RECOVERY_ATTEMPTS: u8 = 5;
const SHUTDOWN_DUMP_TIMEOUT: Duration = Duration::from_secs(8);
const API_STOP_GRACE: Duration = Duration::from_secs(13);

#[allow(clippy::too_many_arguments)]
pub(super) async fn supervise_loop(
    oss_runtime: PathBuf,
    data_root: PathBuf,
    socket_dir: PathBuf,
    local_token: String,
    pw_shared: Arc<RwLock<String>>,
    mut pg_child: Child,
    mut api_child: Child,
    stop_tx: watch::Sender<bool>,
    scheduled_backup: JoinHandle<()>,
) {
    let mut stop = stop_tx.subscribe();
    let (mut epoch, mut backoff, mut healthy_since) = (1u64, MIN_BACKOFF, Instant::now());
    let mut attempts = MAX_RECOVERY_ATTEMPTS;
    'outer: loop {
        let pg_crashed = tokio::select! {
            biased;
            _ = stop.wait_for(|&s| s) => break 'outer,
            _ = pg_child.wait() => true,
            _ = api_child.wait() => false,
        };
        if healthy_since.elapsed() >= HEALTHY_UPTIME_RESET {
            backoff = MIN_BACKOFF;
            attempts = MAX_RECOVERY_ATTEMPTS;
        }
        withdraw_endpoint(&data_root);
        tracing::warn!(
            target: "oss-backend", epoch, postgres_exited = pg_crashed,
            backoff_ms = backoff.as_millis() as u64, "oss backend child exited unexpectedly; restarting"
        );
        if pg_crashed && !terminate_child(&mut api_child, libc::SIGTERM, API_STOP_GRACE).await {
            break 'outer;
        }
        loop {
            if attempts == 0 {
                tracing::error!(target: "oss-backend", epoch, "OSS backend recovery attempts exhausted");
                exec_runtime_metrics::inc(
                    exec_runtime_metrics::OSS_BACKEND_RECOVERY_EXHAUSTED_TOTAL,
                    &[],
                );
                break 'outer;
            }
            tokio::select! {
                biased;
                _ = stop.wait_for(|&s| s) => break 'outer,
                _ = tokio::time::sleep_until(Instant::now() + backoff) => {}
            }
            attempts -= 1;
            backoff = (backoff * 2).min(MAX_BACKOFF);
            match pg_child.try_wait() {
                Ok(Some(_)) => {
                    let replacement = tokio::select! {
                        biased;
                        _ = stop.wait_for(|&s| s) => break 'outer,
                        result = spawn_and_wait_postgres(&oss_runtime, &data_root, &socket_dir) => result,
                    };
                    match replacement {
                        Ok((new_pg, new_pw)) => {
                            *pw_shared.write().unwrap_or_else(|e| e.into_inner()) = new_pw;
                            pg_child = new_pg;
                            record_child_recovery("oss_postgres");
                        }
                        Err(error) => {
                            tracing::warn!(target: "oss-backend", kind = ?error.kind(), attempts, "PostgreSQL replacement failed");
                            continue;
                        }
                    }
                }
                Ok(None) => {}
                Err(error) => {
                    tracing::warn!(target: "oss-backend", kind = ?error.kind(), attempts, "could not read PostgreSQL child state");
                    continue;
                }
            }
            epoch += 1;
            let pw = pw_shared.read().unwrap_or_else(|e| e.into_inner()).clone();
            let spec = ApiLaunchSpec {
                oss_runtime: &oss_runtime,
                data_root: &data_root,
                socket_dir: &socket_dir,
                db_password: &pw,
                local_token: &local_token,
                epoch,
            };
            let replacement = tokio::select! {
                biased;
                _ = stop.wait_for(|&s| s) => break 'outer,
                result = spawn_and_wait_api(spec) => result,
            };
            match replacement {
                Ok(new_api) => {
                    api_child = new_api;
                    healthy_since = Instant::now();
                    record_child_recovery("oss_api");
                    break;
                }
                Err(error) => {
                    tracing::warn!(target: "oss-backend", kind = ?error.kind(), attempts, "API replacement failed")
                }
            }
        }
    }

    stop_tx.send_replace(true);
    withdraw_endpoint(&data_root);
    scheduled_backup.abort();
    let stopped_api = terminate_child(&mut api_child, libc::SIGTERM, API_STOP_GRACE).await;
    let stopped_backup = tokio::time::timeout(Duration::from_secs(1), scheduled_backup)
        .await
        .is_ok();
    if !stopped_backup {
        tracing::warn!(target: "oss-backend", "scheduled backup is still stopping");
    }
    if stopped_api && stopped_backup && matches!(pg_child.try_wait(), Ok(None)) {
        let pw = pw_shared.read().unwrap_or_else(|e| e.into_inner()).clone();
        if let Err(error) = write_logical_backup(
            &oss_runtime,
            &data_root,
            &socket_dir,
            &pw,
            SHUTDOWN_DUMP_TIMEOUT,
        )
        .await
        {
            tracing::warn!(target: "oss-backend", kind = ?error.kind(), "shutdown logical postgres backup skipped");
        }
    }
    let stopped_pg = terminate_child(&mut pg_child, libc::SIGINT, PG_STOP_GRACE).await;
    if stopped_api && stopped_pg {
        tracing::info!(target: "oss-backend", "OSS backend stopped");
    }
}

fn record_child_recovery(child: &str) {
    exec_runtime_metrics::inc(
        exec_runtime_metrics::APP_CHILD_RESTARTS_TOTAL,
        &[("child", child)],
    );
}

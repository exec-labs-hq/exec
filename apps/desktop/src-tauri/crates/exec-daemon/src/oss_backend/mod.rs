//! Sole supervisor for bundled private PostgreSQL and loopback Go API in OSS mode.

mod api;
pub(crate) mod backup_dump;
pub(crate) mod pg_conf;
mod pg_scram;
mod pg_wire;
mod postgres;
pub(crate) mod socket_dir;

#[cfg(test)]
mod tests;

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use exec_domain::cloud_api::oss_endpoint::ENV_API_BASE_URL;
use exec_domain::store::backup::{BackupActivityProbe, BackupPreferences};
use tokio::process::Child;
use tokio::sync::{oneshot, watch};
use tokio::time::Instant;

use crate::accounts::oss_token::{resolve_token_path, rotate_token_file};
use api::{endpoint_file_for, spawn_and_wait_api, ApiLaunchSpec};
use backup_dump::{run_scheduled_oss_backup, write_logical_backup};
use postgres::spawn_and_wait_postgres;
use socket_dir::prepare_socket_dir;

const ENV_SUPERVISE_BACKEND: &str = "EXEC_OSS_SUPERVISE_BACKEND";
const ENV_OSS_RUNTIME_DIR: &str = "EXEC_OSS_RUNTIME_DIR";
const MIN_BACKOFF: Duration = Duration::from_millis(250);
const MAX_BACKOFF: Duration = Duration::from_secs(10);
const HEALTHY_UPTIME_RESET: Duration = Duration::from_secs(30);
const SHUTDOWN_DUMP_TIMEOUT: Duration = Duration::from_secs(8);
const API_STOP_GRACE: Duration = Duration::from_secs(5);
const PG_STOP_GRACE: Duration = Duration::from_secs(8);

pub fn is_oss_mode_enabled() -> bool {
    #[cfg(debug_assertions)]
    if let Ok(raw) = std::env::var("EXEC_OSS_MODE") {
        return matches!(raw.trim().to_ascii_lowercase().as_str(), "1" | "true");
    }
    option_env!("EXEC_OSS_MODE")
        .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true"))
}

pub fn resolve_oss_runtime_dir() -> Option<PathBuf> {
    let candidate = std::env::var_os(ENV_OSS_RUNTIME_DIR)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::current_exe()
                .ok()?
                .parent()?
                .parent()
                .map(|contents| contents.join("Resources/oss-runtime"))
        })?;
    let bins = [
        "bin/exec-api",
        "postgres/bin/postgres",
        "postgres/bin/initdb",
        "postgres/bin/pg_dump",
    ];
    bins.iter()
        .all(|rel| candidate.join(rel).is_file())
        .then_some(candidate)
}

pub(crate) fn should_supervise(
    start_background_services: bool,
    headless_runner: bool,
) -> Option<PathBuf> {
    let on = is_oss_mode_enabled()
        || std::env::var(ENV_SUPERVISE_BACKEND).is_ok_and(|v| v.trim() == "1");
    let ext = std::env::var_os(ENV_API_BASE_URL).is_some_and(|v| !v.is_empty());
    (on && start_background_services && !headless_runner && !ext)
        .then(resolve_oss_runtime_dir)
        .flatten()
}

pub(crate) struct OssBackendHandle {
    runtime: tokio::runtime::Handle,
    stop_tx: watch::Sender<bool>,
    done_rx: Option<oneshot::Receiver<()>>,
}

impl OssBackendHandle {
    pub(crate) fn shutdown(&mut self) {
        let Some(done_rx) = self.done_rx.take() else {
            return;
        };
        let _ = self.stop_tx.send_replace(true);
        let _ = self
            .runtime
            .block_on(async { tokio::time::timeout(Duration::from_secs(22), done_rx).await });
    }
}

impl Drop for OssBackendHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub(crate) fn maybe_start(
    data_root: &Path,
    services: &crate::services::Services,
    start_bg: bool,
    rt: &tokio::runtime::Runtime,
) -> io::Result<Option<OssBackendHandle>> {
    let Some(dir) = should_supervise(start_bg, services.headless_runner) else {
        return Ok(None);
    };
    let (act, rx) = (
        services.harness.clone(),
        services.backup_settings.subscribe(),
    );
    start_with_runtime_dir(&dir, data_root, rt.handle().clone(), act, rx).map(Some)
}

pub(crate) fn start_with_runtime_dir(
    oss_runtime: &Path,
    data_root: &Path,
    runtime: tokio::runtime::Handle,
    activity: Arc<dyn BackupActivityProbe>,
    backup_preferences: watch::Receiver<BackupPreferences>,
) -> io::Result<OssBackendHandle> {
    let local_token = rotate_token_file(&resolve_token_path(data_root))?;
    let socket_dir = prepare_socket_dir(data_root)?;

    let (oss_rt, root, sock, tok) = (
        oss_runtime.to_path_buf(),
        data_root.to_path_buf(),
        socket_dir.clone(),
        local_token.clone(),
    );
    let (pg_child, api_child, initial_pw) = runtime.block_on(async move {
        let (mut pg_child, pw) = spawn_and_wait_postgres(&oss_rt, &root, &sock).await?;
        match spawn_and_wait_api(ApiLaunchSpec {
            oss_runtime: &oss_rt,
            data_root: &root,
            socket_dir: &sock,
            db_password: &pw,
            local_token: &tok,
            epoch: 1,
        })
        .await
        {
            Ok(api_child) => Ok::<_, io::Error>((pg_child, api_child, pw)),
            Err(err) => {
                terminate_child(&mut pg_child, PG_STOP_GRACE).await;
                Err(err)
            }
        }
    })?;

    let (stop_tx, stop_rx) = watch::channel(false);
    let pw_shared = Arc::new(RwLock::new(initial_pw));
    let (done_tx, done_rx) = oneshot::channel();

    runtime.spawn(run_scheduled_oss_backup(
        oss_runtime.to_path_buf(),
        data_root.to_path_buf(),
        socket_dir.clone(),
        pw_shared.clone(),
        activity,
        backup_preferences,
        stop_rx.clone(),
    ));

    let (sup_rt, sup_root) = (oss_runtime.to_path_buf(), data_root.to_path_buf());
    runtime.spawn(async move {
        supervise_loop(
            sup_rt,
            sup_root,
            socket_dir,
            local_token,
            pw_shared,
            pg_child,
            api_child,
            stop_rx,
        )
        .await;
        let _ = done_tx.send(());
    });

    Ok(OssBackendHandle {
        runtime,
        stop_tx,
        done_rx: Some(done_rx),
    })
}

#[allow(clippy::too_many_arguments)]
async fn supervise_loop(
    oss_runtime: PathBuf,
    data_root: PathBuf,
    socket_dir: PathBuf,
    local_token: String,
    pw_shared: Arc<RwLock<String>>,
    mut pg_child: Child,
    mut api_child: Child,
    mut stop: watch::Receiver<bool>,
) {
    let (mut epoch, mut backoff, mut healthy_since) = (1u64, MIN_BACKOFF, Instant::now());
    'outer: loop {
        let pg_crashed = tokio::select! {
            biased;
            _ = stop.wait_for(|&s| s) => break 'outer,
            _ = pg_child.wait() => true,
            _ = api_child.wait() => false,
        };
        if healthy_since.elapsed() >= HEALTHY_UPTIME_RESET {
            backoff = MIN_BACKOFF;
        }
        tracing::warn!(
            target: "oss-backend", epoch, postgres_exited = pg_crashed,
            backoff_ms = backoff.as_millis() as u64, "oss backend child exited unexpectedly; restarting"
        );
        if pg_crashed {
            terminate_child(&mut api_child, API_STOP_GRACE).await;
        }
        loop {
            tokio::select! {
                biased;
                _ = stop.wait_for(|&s| s) => break 'outer,
                _ = tokio::time::sleep_until(Instant::now() + backoff) => {}
            }
            backoff = (backoff * 2).min(MAX_BACKOFF);
            if pg_crashed || pg_child.try_wait().ok().flatten().is_some() {
                let Ok((new_pg, new_pw)) =
                    spawn_and_wait_postgres(&oss_runtime, &data_root, &socket_dir).await
                else {
                    continue;
                };
                *pw_shared.write().unwrap_or_else(|e| e.into_inner()) = new_pw;
                pg_child = new_pg;
            }
            epoch += 1;
            let pw = pw_shared.read().unwrap_or_else(|e| e.into_inner()).clone();
            if let Ok(new_api) = spawn_and_wait_api(ApiLaunchSpec {
                oss_runtime: &oss_runtime,
                data_root: &data_root,
                socket_dir: &socket_dir,
                db_password: &pw,
                local_token: &local_token,
                epoch,
            })
            .await
            {
                api_child = new_api;
                healthy_since = Instant::now();
                break;
            }
        }
    }

    let pw = pw_shared.read().unwrap_or_else(|e| e.into_inner()).clone();
    if write_logical_backup(
        &oss_runtime,
        &data_root,
        &socket_dir,
        &pw,
        SHUTDOWN_DUMP_TIMEOUT,
    )
    .await
    .is_err()
    {
        tracing::warn!(target: "oss-backend", "shutdown logical postgres backup skipped");
    }
    terminate_child(&mut api_child, API_STOP_GRACE).await;
    let _ = fs::remove_file(endpoint_file_for(&data_root));
    terminate_child(&mut pg_child, PG_STOP_GRACE).await;
    tracing::info!(target: "oss-backend", "oss backend stopped cleanly");
}

async fn terminate_child(child: &mut Child, grace: Duration) {
    if child.try_wait().ok().flatten().is_some() {
        return;
    }
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        unsafe {
            libc::kill(pid as i32, libc::SIGTERM);
        }
    }
    if tokio::time::timeout(grace, child.wait()).await.is_err() {
        let _ = child.start_kill();
        let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
    }
}

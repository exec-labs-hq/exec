//! Sole supervisor for bundled private PostgreSQL and loopback Go API in OSS mode.

mod api;
pub(crate) mod backup_dump;
pub(crate) mod pg_conf;
mod pg_scram;
mod pg_wire;
mod postgres;
mod recovery;
pub(crate) mod socket_dir;

#[cfg(test)]
mod tests;

use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use exec_domain::cloud_api::oss_endpoint::ENV_API_BASE_URL;
use exec_domain::store::backup::{BackupActivityProbe, BackupPreferences};
use tokio::sync::{oneshot, watch};

use crate::accounts::oss_token::{resolve_token_path, rotate_token_file};
use api::{
    prepare_endpoint, resolve_oss_runtime_dir, spawn_and_wait_api, terminate_child, ApiLaunchSpec,
};
use backup_dump::run_scheduled_oss_backup;
use postgres::spawn_and_wait_postgres;
use recovery::supervise_loop;
use socket_dir::prepare_socket_dir;

const ENV_SUPERVISE_BACKEND: &str = "EXEC_OSS_SUPERVISE_BACKEND";
const PG_STOP_GRACE: Duration = Duration::from_secs(8);
// Includes the two forced-reap windows and margin for task scheduling.
const SHUTDOWN_WAIT: Duration = Duration::from_secs(35);

pub fn is_oss_mode_enabled() -> bool {
    #[cfg(debug_assertions)]
    if let Ok(raw) = std::env::var("EXEC_OSS_MODE") {
        return matches!(raw.trim().to_ascii_lowercase().as_str(), "1" | "true");
    }
    option_env!("EXEC_OSS_MODE")
        .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true"))
}

fn configured_runtime(
    start_background_services: bool,
    headless_runner: bool,
) -> io::Result<Option<PathBuf>> {
    let forced = std::env::var(ENV_SUPERVISE_BACKEND).is_ok_and(|v| v.trim() == "1");
    let oss = is_oss_mode_enabled();
    let external = std::env::var_os(ENV_API_BASE_URL).is_some_and(|v| !v.is_empty());
    if !start_background_services || headless_runner || external || !(oss || forced) {
        return Ok(None);
    }
    let runtime = resolve_oss_runtime_dir();
    if runtime.is_none() && (forced || !cfg!(debug_assertions)) {
        tracing::error!(target: "oss-backend", "bundled OSS runtime is incomplete");
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "bundled OSS runtime is incomplete",
        ));
    }
    Ok(runtime)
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
            .block_on(async { tokio::time::timeout(SHUTDOWN_WAIT, done_rx).await });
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
    let Some(dir) = configured_runtime(start_bg, services.headless_runner)? else {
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
    prepare_endpoint(data_root)?;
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
                terminate_child(&mut pg_child, libc::SIGINT, PG_STOP_GRACE).await;
                Err(err)
            }
        }
    })?;

    let (stop_tx, stop_rx) = watch::channel(false);
    let pw_shared = Arc::new(RwLock::new(initial_pw));
    let (done_tx, done_rx) = oneshot::channel();

    let scheduled_backup = runtime.spawn(run_scheduled_oss_backup(
        oss_runtime.to_path_buf(),
        data_root.to_path_buf(),
        socket_dir.clone(),
        pw_shared.clone(),
        activity,
        backup_preferences,
        stop_rx,
    ));

    let (sup_rt, sup_root) = (oss_runtime.to_path_buf(), data_root.to_path_buf());
    let supervisor_stop = stop_tx.clone();
    runtime.spawn(async move {
        supervise_loop(
            sup_rt,
            sup_root,
            socket_dir,
            local_token,
            pw_shared,
            pg_child,
            api_child,
            supervisor_stop,
            scheduled_backup,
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

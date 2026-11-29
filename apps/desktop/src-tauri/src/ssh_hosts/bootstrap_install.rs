//! Remote Linux runner status inspection, bundle streaming install, and service launch.

use std::path::{Path, PathBuf};
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use exec_protocol::EXEC_PROTOCOL_VERSION;
use serde::Deserialize;
use tauri::{AppHandle, Manager};

use super::ssh_route::SshRoute;
use super::transport::{random_hex_16, run_ssh_command, run_ssh_file};

const STATUS_TIMEOUT: Duration = Duration::from_secs(12);
const INSTALL_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_BUNDLE_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;
const INSTALLER: &[u8] = include_bytes!("../../../../../scripts/ssh/install-linux-runner.sh");

const DETACHED_EXECD_PY: &[u8] = br#"import os, subprocess
h = os.path.expanduser("~")
b = os.path.join(h, ".local/share/exec/runner/current/bin/execd")
d, w = os.path.join(h, ".local/share/exec/data"), os.path.join(h, "exec")
os.makedirs(d, mode=0o700, exist_ok=True); os.makedirs(w, mode=0o700, exist_ok=True)
subprocess.Popen([b, "--runner-mode", "--data-root", d, "--home-root", w],
    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
"#;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunnerStatusOutput {
    pub runner_instance_id: String,
    pub public_key: String,
    pub version: Option<String>,
    pub exec_version: Option<String>,
    pub protocol_version: Option<u32>,
    pub enrolled: bool,
    pub enrollment_id: Option<String>,
    pub user_id: Option<String>,
    pub revoked: bool,
    pub daemon_listening: bool,
}

struct RemoteExec<'a> {
    route: &'a SshRoute,
    known_hosts: &'a Path,
}

impl RemoteExec<'_> {
    async fn call(&self, args: &[&str]) -> Result<(i32, Vec<u8>), ServiceError> {
        run_ssh_command(self.route, self.known_hosts, args, None, STATUS_TIMEOUT).await
    }

    async fn pipe(
        &self,
        args: &[&str],
        stdin: &[u8],
        timeout: Duration,
    ) -> Result<(i32, Vec<u8>), ServiceError> {
        run_ssh_command(self.route, self.known_hosts, args, Some(stdin), timeout).await
    }
}

pub(super) async fn ensure_remote_runner(
    app: &AppHandle,
    route: &SshRoute,
    known_hosts: &Path,
) -> Result<RunnerStatusOutput, ServiceError> {
    let remote = RemoteExec { route, known_hosts };
    let bundle_dir = resolve_bundle_dir(app);
    if let Some(status) = probe_runner_status(&remote).await? {
        if status.revoked {
            return Err(revoked_error());
        }
        let compat = status.protocol_version == Some(EXEC_PROTOCOL_VERSION);
        let current_release = status.exec_version.as_deref() == Some(env!("CARGO_PKG_VERSION"));
        if compat && status.daemon_listening && (current_release || bundle_dir.is_none()) {
            return Ok(status);
        }
        if !compat && bundle_dir.is_none() {
            return Err(ServiceError::new(
                "incompatible_version",
                "Update the Exec runner on this SSH host to match this version of Exec.",
                false,
            ));
        }
    }

    if let Some(bundle_dir) = bundle_dir {
        install_bundle_over_ssh(&remote, &bundle_dir).await?;
    } else {
        start_existing_daemon(&remote).await?;
    }

    for _ in 0..20 {
        if let Some(status) = probe_runner_status(&remote).await? {
            if status.revoked {
                return Err(revoked_error());
            }
            if status.daemon_listening {
                return Ok(status);
            }
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    probe_runner_status(&remote).await?.ok_or_else(|| {
        ServiceError::new(
            "runner_missing",
            "Exec runner is not installed or running on this SSH host yet.",
            true,
        )
    })
}

async fn probe_runner_status(
    remote: &RemoteExec<'_>,
) -> Result<Option<RunnerStatusOutput>, ServiceError> {
    for bin in [
        "~/.local/share/exec/runner/current/bin/execd",
        "~/.local/share/exec/current/bin/execd",
    ] {
        let args = [
            bin,
            "runner",
            "status",
            "--data-root",
            "~/.local/share/exec/data",
        ];
        let (code, out) = remote.call(&args).await?;
        if code == 0 {
            if let Ok(parsed) = serde_json::from_slice::<RunnerStatusOutput>(&out) {
                return Ok(Some(parsed));
            }
        }
    }
    Ok(None)
}

async fn install_bundle_over_ssh(
    remote: &RemoteExec<'_>,
    bundle_dir: &Path,
) -> Result<(), ServiceError> {
    let (code, arch_out) = remote.call(&["uname", "-m"]).await?;
    let arch = match (code, String::from_utf8_lossy(&arch_out).trim()) {
        (0, "x86_64" | "amd64") => "x86_64",
        (0, "aarch64" | "arm64") => "aarch64",
        _ => {
            return Err(ServiceError::new(
                "unsupported_remote_arch",
                "This SSH host architecture is not supported. Use x86_64 or arm64 Linux.",
                false,
            ))
        }
    };
    let archive_name = format!("exec-runner-linux-{arch}.tar.gz");
    let archive_path = bundle_dir.join(&archive_name);
    let sha_path = bundle_dir.join(format!("{archive_name}.sha256"));
    let archive = tokio::fs::File::open(archive_path)
        .await
        .map_err(|_| missing_bundle())?;
    let metadata = archive.metadata().await.map_err(|_| missing_bundle())?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_BUNDLE_ARCHIVE_BYTES {
        return Err(missing_bundle());
    }
    let sha = tokio::fs::read_to_string(sha_path)
        .await
        .map_err(|_| missing_bundle())?;
    let mut checksum = sha.split_whitespace();
    let digest = checksum
        .next()
        .filter(|value| {
            value.len() == 64
                && value
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
        .ok_or_else(missing_bundle)?;
    if checksum.next() != Some(archive_name.as_str()) || checksum.next().is_some() {
        return Err(missing_bundle());
    }
    let transaction = random_hex_16()?;
    let installer = format!("~/.local/share/exec/install-{transaction}.sh");
    let (directory_status, _) = remote
        .call(&["install", "-d", "-m", "0700", "~/.local/share/exec"])
        .await?;
    if directory_status != 0 {
        return Err(install_failed());
    }
    let (upload_status, _) = remote
        .pipe(
            &["install", "-m", "0700", "/dev/stdin", &installer],
            INSTALLER,
            STATUS_TIMEOUT,
        )
        .await?;
    if upload_status != 0 {
        return Err(install_failed());
    }
    let protocol = EXEC_PROTOCOL_VERSION.to_string();
    let result = run_ssh_file(
        remote.route,
        remote.known_hosts,
        &[
            "bash",
            &installer,
            env!("CARGO_PKG_VERSION"),
            digest,
            &protocol,
            &transaction,
        ],
        archive,
        INSTALL_TIMEOUT,
    )
    .await;
    let cleanup = remote.call(&["rm", "-f", &installer]).await;
    if !matches!(cleanup, Ok((0, _))) {
        tracing::warn!(target: "ssh-hosts", code = "installer_cleanup", "SSH runner installer cleanup failed");
    }
    let (status, _) = result?;
    if status != 0 {
        tracing::warn!(target: "ssh-hosts", status, "SSH runner activation failed");
        return Err(install_failed());
    }
    Ok(())
}

fn missing_bundle() -> ServiceError {
    ServiceError::new(
        "runner_bundle_missing",
        "A verified Linux runner bundle for this host was not found on this Mac.",
        false,
    )
}

fn install_failed() -> ServiceError {
    ServiceError::new(
        "runner_install_failed",
        "Could not activate the Exec runner on the SSH host.",
        true,
    )
}

async fn start_existing_daemon(remote: &RemoteExec<'_>) -> Result<(), ServiceError> {
    let (src, dst) = (
        "~/.local/share/exec/current",
        "~/.local/share/exec/runner/current",
    );
    let _ = remote.call(&["ln", "-sfn", src, dst]).await;
    let _ = remote.call(&["systemctl", "--user", "daemon-reload"]).await;
    let (sys_code, _) = remote
        .call(&["systemctl", "--user", "enable", "--now", "execd.service"])
        .await?;
    if sys_code != 0 {
        let _ = remote
            .pipe(&["python3", "-"], DETACHED_EXECD_PY, STATUS_TIMEOUT)
            .await?;
    }
    Ok(())
}

fn resolve_bundle_dir(app: &AppHandle) -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("EXEC_LINUX_RUNNER_BUNDLE_DIR").map(PathBuf::from) {
        if dir.is_dir() {
            return Some(dir);
        }
    }
    app.path()
        .resource_dir()
        .ok()
        .map(|d| d.join("linux-runner"))
        .filter(|d| d.is_dir())
}

fn revoked_error() -> ServiceError {
    ServiceError::new(
        "runner_revoked",
        "This SSH host's enrollment was revoked. Remove and reconnect the host to re-enroll.",
        false,
    )
}

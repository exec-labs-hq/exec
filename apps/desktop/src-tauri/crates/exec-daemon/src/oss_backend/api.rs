//! Bundled Go API (`exec-api`) child spawning and authenticated readiness probing.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};
use std::{fs, io};

use exec_domain::cloud_api::oss_endpoint::{
    managed_endpoint_marker, read_validated_endpoint, resolve_endpoint_file_path,
    ENDPOINT_FILE_NAME, ENV_OSS_API_ENDPOINT_FILE,
};
use tokio::process::{Child, Command as TokioCommand};

use crate::accounts::oss_token::{resolve_token_path, ENV_TOKEN_FILE};

const ENV_OSS_RUNTIME_DIR: &str = "EXEC_OSS_RUNTIME_DIR";
const API_READY_TIMEOUT: Duration = Duration::from_secs(35);
const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const PROVIDERS_FILE_NAME: &str = "oss-providers.json";

pub(super) fn resolve_oss_runtime_dir() -> Option<PathBuf> {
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
        "postgres/bin/psql",
    ];
    bins.iter()
        .all(|rel| candidate.join(rel).is_file())
        .then_some(candidate)
}

pub(super) struct ApiLaunchSpec<'a> {
    pub oss_runtime: &'a Path,
    pub data_root: &'a Path,
    pub socket_dir: &'a Path,
    pub db_password: &'a str,
    pub local_token: &'a str,
    pub epoch: u64,
}

pub(crate) fn build_database_url(socket_dir: &Path, password: &str) -> String {
    let encoded_host = percent_encode_component(socket_dir.as_os_str().as_encoded_bytes());
    let encoded_pw = percent_encode_component(password.as_bytes());
    format!("postgres://exec:{encoded_pw}@/exec?host={encoded_host}&port=5432&sslmode=disable")
}

fn percent_encode_component(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub(crate) fn endpoint_file_for(data_root: &Path) -> PathBuf {
    resolve_endpoint_file_path(Some(data_root))
        .unwrap_or_else(|| data_root.join(ENDPOINT_FILE_NAME))
}

pub(super) fn prepare_endpoint(data_root: &Path) -> io::Result<()> {
    let endpoint = endpoint_file_for(data_root);
    // Presence fences clients from the development default throughout restarts.
    super::pg_conf::write_private_secret(&managed_endpoint_marker(&endpoint), "1")?;
    remove_endpoint(&endpoint)
}

pub(super) fn withdraw_endpoint(data_root: &Path) {
    if let Err(error) = remove_endpoint(&endpoint_file_for(data_root)) {
        tracing::warn!(target: "oss-backend", kind = ?error.kind(), "could not withdraw the OSS API endpoint");
    }
}

fn remove_endpoint(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

struct PendingEndpoint(PathBuf);

impl Drop for PendingEndpoint {
    fn drop(&mut self) {
        let _ = remove_endpoint(&self.0);
    }
}

pub(super) async fn spawn_and_wait_api(spec: ApiLaunchSpec<'_>) -> io::Result<Child> {
    let api_bin = spec.oss_runtime.join("bin/exec-api");
    let endpoint_file = endpoint_file_for(spec.data_root);
    let mut pending_path = endpoint_file.as_os_str().to_os_string();
    pending_path.push(".pending");
    let pending = PendingEndpoint(pending_path.into());
    remove_endpoint(&pending.0)?;
    let token_file = resolve_token_path(spec.data_root);
    let providers_file = spec.data_root.join(PROVIDERS_FILE_NAME);
    let database_url = build_database_url(spec.socket_dir, spec.db_password);

    let mut cmd = TokioCommand::new(&api_bin);
    cmd.env_clear()
        .arg("--oss-migrate")
        .env("EXEC_OSS_MODE", "true")
        .env("EXEC_OSS_AUTO_MIGRATE", "1")
        .env("EXEC_API_LISTEN_ADDR", "127.0.0.1:0")
        .env(ENV_OSS_API_ENDPOINT_FILE, &pending.0)
        .env("EXEC_OSS_SUPERVISOR_EPOCH", spec.epoch.to_string())
        .env(ENV_TOKEN_FILE, &token_file)
        .env("EXEC_OSS_PROVIDERS_FILE", &providers_file)
        .env("DATABASE_URL", database_url)
        .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    for passthrough in [
        "HOME",
        "TMPDIR",
        "USER",
        "GOOGLE_GEMINI_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "OPENROUTER_API_KEY",
    ] {
        if let Some(val) = std::env::var_os(passthrough).filter(|v| !v.is_empty()) {
            cmd.env(passthrough, val);
        }
    }

    let mut child = cmd.spawn()?;
    let http = reqwest::Client::builder()
        .connect_timeout(Duration::from_millis(500))
        .timeout(PROBE_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()
        .map_err(|_| io::Error::other("probe http client unavailable"))?;

    let deadline = Instant::now() + API_READY_TIMEOUT;
    loop {
        if let Some(status) = child.try_wait()? {
            return Err(io::Error::other(format!(
                "exec-api exited during startup: {status}"
            )));
        }
        if let Ok((record, mut url)) = read_validated_endpoint(&pending.0) {
            if record.epoch == spec.epoch && child.id() == Some(record.pid) {
                if let Ok(mut segs) = url.path_segments_mut() {
                    segs.extend(["v1", "orchestration", "settings"]);
                }
                if let Ok(resp) = http.get(url).bearer_auth(spec.local_token).send().await {
                    if resp.status() == reqwest::StatusCode::OK {
                        fs::rename(&pending.0, &endpoint_file)?;
                        tracing::info!(
                            target: "oss-backend",
                            epoch = spec.epoch,
                            pid = record.pid,
                            "bundled exec-api ready"
                        );
                        return Ok(child);
                    }
                }
            }
        }
        if Instant::now() >= deadline {
            let _ = child.start_kill();
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "bundled exec-api readiness timed out",
            ));
        }
        tokio::time::sleep(Duration::from_millis(75)).await;
    }
}

pub(super) async fn terminate_child(child: &mut Child, signal: i32, grace: Duration) -> bool {
    if child.try_wait().ok().flatten().is_some() {
        return true;
    }
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        unsafe {
            libc::kill(pid as i32, signal);
        }
    }
    #[cfg(not(unix))]
    let _ = signal;
    if matches!(tokio::time::timeout(grace, child.wait()).await, Ok(Ok(_))) {
        return true;
    }
    let _ = child.start_kill();
    let reaped = matches!(
        tokio::time::timeout(Duration::from_secs(2), child.wait()).await,
        Ok(Ok(_))
    );
    if !reaped {
        tracing::error!(target: "oss-backend", signal, "backend child could not be reaped");
    }
    reaped
}

//! Fetch completely over HTTPS before handing a private file to an interpreter.
//! No renderer URL, remote command manifest, shell -c, or streamed execution.

use std::ffi::OsString;
use std::time::Duration;

use crate::reliability::ServiceError;

const MAX_SCRIPT_BYTES: usize = 2 * 1024 * 1024;
const RUNNER: &str = r#"#!/bin/bash
set -u
install_dir=$1
interpreter=$2
cleanup() {
  /bin/rm -f -- "$install_dir/vendor.sh" "$install_dir/run.sh" "$install_dir/started"
  /bin/rmdir -- "$install_dir" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
exec 3< "$install_dir/vendor.sh" || exit 1
: > "$install_dir/started" || exit 1
# Keep the downloaded input alive if startup confirmation times out as we begin.
"$interpreter" /dev/fd/3
result=$?
if [ "$result" -eq 0 ]; then
  printf '\nInstaller finished. Return to Exec to check the agent and enable it.\n'
else
  printf '\nInstallation did not finish (exit code %s). Review the output above, then try Install again in Exec.\n' "$result"
fi
exit "$result"
"#;

pub(super) struct PreparedInstall(tempfile::TempDir);

impl PreparedInstall {
    pub(super) fn arguments(&self, interpreter: &str) -> Vec<OsString> {
        vec![
            self.0.path().join("run.sh").into_os_string(),
            self.0.path().into(),
            interpreter.into(),
        ]
    }

    pub(super) async fn handoff(self, deadline: tokio::time::Instant) -> Result<(), ServiceError> {
        self.confirm_started(deadline.saturating_duration_since(tokio::time::Instant::now()))
            .await
    }

    async fn confirm_started(self, timeout: Duration) -> Result<(), ServiceError> {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            if self.0.path().join("started").exists() || !self.0.path().exists() {
                // A fast runner can already have finished and cleaned its files.
                let _ = self.0.keep();
                return Ok(());
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(ServiceError::new(
                    "harness_install_start_unconfirmed",
                    "Could not confirm the installer started. Check Terminal before trying again.",
                    true,
                ));
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
}

pub(super) async fn prepare(url: &str) -> Result<PreparedInstall, ServiceError> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .map_err(|_| download_failed())?;
    let bytes = download(&client, url).await?;
    persist(bytes).await
}

async fn persist(bytes: Vec<u8>) -> Result<PreparedInstall, ServiceError> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("exec-agent-install-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    let dir = builder.tempdir().map_err(|_| prepare_failed())?;
    tokio::fs::write(dir.path().join("vendor.sh"), bytes)
        .await
        .map_err(|_| prepare_failed())?;
    tokio::fs::write(dir.path().join("run.sh"), RUNNER)
        .await
        .map_err(|_| prepare_failed())?;
    Ok(PreparedInstall(dir))
}

async fn download(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, ServiceError> {
    let mut response = client
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| download_failed())?;
    if response
        .content_length()
        .is_some_and(|size| size > MAX_SCRIPT_BYTES as u64)
    {
        return Err(download_failed());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| download_failed())? {
        if chunk.len() > MAX_SCRIPT_BYTES - bytes.len() {
            return Err(download_failed());
        }
        bytes.extend_from_slice(&chunk);
    }
    // Never execute an HTML login/error page or a binary as a shell installer.
    if !bytes.starts_with(b"#!") || bytes.contains(&0) {
        return Err(download_failed());
    }
    Ok(bytes)
}

fn download_failed() -> ServiceError {
    ServiceError::new(
        "harness_install_download_failed",
        "Could not download the vendor installer. Check your connection and try again.",
        true,
    )
}

fn prepare_failed() -> ServiceError {
    ServiceError::new(
        "harness_install_prepare_failed",
        "Could not prepare the installer. Try again.",
        true,
    )
}

#[cfg(test)]
#[path = "install_script_tests.rs"]
mod tests;

#[cfg(all(test, unix))]
#[path = "install_startup_tests.rs"]
mod startup_tests;

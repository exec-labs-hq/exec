//! Discrete `/usr/bin/ssh` argument builder and bounded helper execution.
//!
//! Never invokes `sh -c` and always uses bounded `try_wait` + `tokio::time::timeout`.

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use ring::rand::{SecureRandom, SystemRandom};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};

use super::ssh_route::SshRoute;
pub(super) use super::transport_handshake::open_ssh_stdio_client;
#[cfg(test)]
pub use super::transport_handshake::{verify_ssh_ready_banner, SshReadyBanner};

const MAX_CMD_STDOUT_BYTES: usize = 256 * 1024;

pub(super) async fn run_ssh_command(
    route: &SshRoute,
    known_hosts_path: &Path,
    remote_args: &[&str],
    stdin_bytes: Option<&[u8]>,
    timeout: Duration,
) -> Result<(i32, Vec<u8>), ServiceError> {
    let args = route.live_args(known_hosts_path, remote_args)?;
    run_ssh_args(args, stdin_bytes.map(std::io::Cursor::new), timeout).await
}

pub(super) async fn run_ssh_file(
    route: &SshRoute,
    known_hosts_path: &Path,
    remote_args: &[&str],
    input: tokio::fs::File,
    timeout: Duration,
) -> Result<(i32, Vec<u8>), ServiceError> {
    let args = route.live_args(known_hosts_path, remote_args)?;
    run_ssh_args(args, Some(input), timeout).await
}

pub(super) async fn run_ssh_args<R: AsyncRead + Unpin>(
    args: Vec<String>,
    input: Option<R>,
    timeout: Duration,
) -> Result<(i32, Vec<u8>), ServiceError> {
    let mut cmd = tokio::process::Command::new("/usr/bin/ssh");
    cmd.args(&args)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|_| ssh_failed())?;
    let child_stdin = child.stdin.take();
    let mut stdout = child.stdout.take().ok_or_else(ssh_failed)?;

    tokio::time::timeout(timeout, async move {
        if let (Some(mut pipe), Some(mut reader)) = (child_stdin, input) {
            tokio::io::copy(&mut reader, &mut pipe)
                .await
                .map_err(|_| ssh_failed())?;
            pipe.shutdown().await.map_err(|_| ssh_failed())?;
        }
        let mut out = Vec::new();
        let mut buf = [0u8; 4096];
        loop {
            let n = stdout.read(&mut buf).await.map_err(|_| ssh_failed())?;
            if n == 0 {
                break;
            }
            if out.len() + n > MAX_CMD_STDOUT_BYTES {
                let _ = child.kill().await;
                return Err(ssh_failed());
            }
            out.extend_from_slice(&buf[..n]);
        }
        loop {
            match child.try_wait().map_err(|_| ssh_failed())? {
                Some(status) => return Ok((status.code().unwrap_or(1), out)),
                None => tokio::time::sleep(Duration::from_millis(15)).await,
            }
        }
    })
    .await
    .map_err(|_| ssh_failed())?
}

pub fn random_hex_16() -> Result<String, ServiceError> {
    let mut bytes = [0u8; 16];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| ServiceError::internal())?;
    let mut out = String::with_capacity(32);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    Ok(out)
}

pub(super) fn ssh_failed() -> ServiceError {
    ServiceError::new(
        "ssh_connection_failed",
        "Could not open an SSH channel to the host.",
        true,
    )
}

//! Streaming archive download, SHA-256 verification, macOS codesign checks, and atomic swap.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use super::manifest::{validate_update_url_with_policy, MAX_UPDATE_ARCHIVE_BYTES};

#[derive(Default)]
pub(crate) struct InstallCancel {
    cancelled: AtomicBool,
    notify: tokio::sync::Notify,
}

impl InstallCancel {
    pub(crate) fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
        self.notify.notify_waiters();
    }
    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }
}

pub(crate) struct StagingGuard(pub(crate) PathBuf);

impl StagingGuard {
    pub(crate) fn create_in(parent: &Path) -> io::Result<Self> {
        let name = format!(
            ".exec-update-staging-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        );
        let dir = parent.join(name);
        create_private_dir(&dir)?;
        Ok(Self(dir))
    }
}

impl Drop for StagingGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(super) fn create_private_dir(path: &Path) -> io::Result<()> {
    let mut b = std::fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
    b.create(path)
}

pub(crate) fn build_http_client(loopback: bool) -> Result<reqwest::Client, &'static str> {
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::custom(move |a| {
            let ok = validate_update_url_with_policy(a.url().as_str(), loopback).is_ok();
            if a.previous().len() >= 5 || !ok {
                a.error("disallowed update redirect")
            } else {
                a.follow()
            }
        }));
    if loopback {
        builder = builder.no_proxy();
    }
    builder.build().map_err(|_| "http_client_init_failed")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum InstallStepError {
    Cancelled,
    DownloadFailed(&'static str),
    VerificationFailed(&'static str),
}

const fn dl(c: &'static str) -> InstallStepError {
    InstallStepError::DownloadFailed(c)
}

pub(super) const fn vf(c: &'static str) -> InstallStepError {
    InstallStepError::VerificationFailed(c)
}

pub(crate) async fn download_and_verify_archive(
    client: &reqwest::Client,
    url: &reqwest::Url,
    expected_size: u64,
    expected_sha256: &str,
    archive_path: &Path,
    cancel: &InstallCancel,
    mut on_progress: impl FnMut(u64),
) -> Result<(), InstallStepError> {
    if cancel.is_cancelled() {
        return Err(InstallStepError::Cancelled);
    }
    if expected_size == 0 || expected_size > MAX_UPDATE_ARCHIVE_BYTES {
        return Err(vf("invalid_expected_size"));
    }
    let mut resp = tokio::select! {
        biased;
        _ = cancel.notify.notified() => return Err(InstallStepError::Cancelled),
        r = client.get(url.clone()).send() => r.map_err(|_| dl("request_failed"))?,
    };
    if !resp.status().is_success() {
        return Err(dl("http_status"));
    }
    if resp.content_length().is_some_and(|n| n != expected_size) {
        return Err(vf("content_length_mismatch"));
    }
    let mut file = tokio::fs::File::create(archive_path)
        .await
        .map_err(|_| dl("create_failed"))?;
    let (mut hasher, mut downloaded, mut last_emit) = (Sha256::new(), 0u64, Instant::now());
    while let Some(chunk) = tokio::select! {
        biased;
        _ = cancel.notify.notified() => return Err(InstallStepError::Cancelled),
        c = tokio::time::timeout(Duration::from_secs(30), resp.chunk()) => {
            c.map_err(|_| dl("chunk_timeout"))?.map_err(|_| dl("chunk_read_failed"))?
        }
    } {
        if cancel.is_cancelled() {
            return Err(InstallStepError::Cancelled);
        }
        downloaded = downloaded.saturating_add(chunk.len() as u64);
        if downloaded > expected_size || downloaded > MAX_UPDATE_ARCHIVE_BYTES {
            return Err(vf("size_exceeded"));
        }
        hasher.update(&chunk);
        file.write_all(&chunk)
            .await
            .map_err(|_| dl("write_failed"))?;
        if last_emit.elapsed() >= Duration::from_millis(100) || downloaded == expected_size {
            on_progress(downloaded);
            last_emit = Instant::now();
        }
    }
    file.flush().await.map_err(|_| dl("flush_failed"))?;
    file.sync_all().await.map_err(|_| dl("sync_failed"))?;
    if cancel.is_cancelled() {
        return Err(InstallStepError::Cancelled);
    }
    if downloaded != expected_size {
        return Err(vf("size_mismatch"));
    }
    let actual: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    (actual == expected_sha256)
        .then_some(())
        .ok_or_else(|| vf("sha256_mismatch"))
}

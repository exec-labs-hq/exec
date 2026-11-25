#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Real-filesystem audio drive fixture for SL10 tests.
#[path = "audio_stream_server_test.rs"]
mod server;

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_domain::cloud_api::{
    send_authorized_stream, CloudApiClient, MediaProfile, Request, StreamFailure, StreamOutcome,
};
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::effects_audio::AudioEffects;
use super::fences::{BoxFuture, Fences};
use crate::studio::{
    deadline::Deadline,
    host::errors,
    manifest::{Media, MediaKind, AUDIO_MAX_BYTES},
    media_stream::{self, StreamMeta},
    test_project,
    video::derive::ProbeFacts,
};
pub(super) use server::{stream_server, ScopedDir, StreamReply};

pub(super) struct DiskAudioHarness {
    _temp: ScopedDir,
    pub(super) project: Arc<crate::studio::state::Project>,
    pub(super) client: CloudApiClient,
    pub(super) probe_duration_ms: u64,
    pub(super) fail_probe: bool,
    pub(super) cancel_after_chunks: Option<usize>,
    pub(super) saw_part_mid_stream: AtomicBool,
    pub(super) close_client_mid_stream: Option<Arc<AtomicBool>>,
    pub(super) saved_to_library: AtomicBool,
    pub(super) derived_peaks: Mutex<Vec<String>>,
    pub(super) completed: Mutex<Option<Value>>,
    pub(super) blob_existed_before_complete: AtomicBool,
}

impl DiskAudioHarness {
    pub(super) fn new(client: CloudApiClient, probe_duration_ms: u64) -> Self {
        let temp = ScopedDir::new();
        let proj_dir = temp.path().join("canvas");
        fs::create_dir_all(proj_dir.join("media")).unwrap();
        Self {
            _temp: temp,
            project: test_project::project(proj_dir, 1),
            client,
            probe_duration_ms,
            fail_probe: false,
            cancel_after_chunks: None,
            saw_part_mid_stream: AtomicBool::new(false),
            close_client_mid_stream: None,
            saved_to_library: AtomicBool::new(false),
            derived_peaks: Mutex::new(Vec::new()),
            completed: Mutex::new(None),
            blob_existed_before_complete: AtomicBool::new(false),
        }
    }

    pub(super) fn media_files_recursive(&self) -> Vec<PathBuf> {
        fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
            for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
                let p = entry.path();
                if p.is_dir() {
                    walk(&p, out);
                } else {
                    out.push(p);
                }
            }
        }
        let mut out = Vec::new();
        walk(&self.project.directory.join("media"), &mut out);
        out
    }
}

impl AudioEffects for DiskAudioHarness {
    fn host(
        &self,
        op: &'static str,
        args: Value,
        _: Deadline,
    ) -> BoxFuture<'_, Result<Value, ServiceError>> {
        if op == "generation.complete" {
            if let Some(first) = args["outputs"].as_array().and_then(|a| a.first()) {
                let (h, ext) = (
                    first["hash"].as_str().unwrap_or(""),
                    first["ext"].as_str().unwrap_or(""),
                );
                let p = self
                    .project
                    .directory
                    .join("media")
                    .join(&h[..2.min(h.len())])
                    .join(format!("{h}.{ext}"));
                self.blob_existed_before_complete
                    .store(p.is_file(), Ordering::Release);
            }
            *self.completed.lock().unwrap() = Some(args);
        }
        Box::pin(async { Ok(json!({})) })
    }
    fn fail(&self, _: Value, _: Deadline) -> BoxFuture<'_, Result<Value, ServiceError>> {
        Box::pin(async { Ok(json!({})) })
    }
    fn read_audio_refs(
        &self,
        _: Vec<(String, String)>,
    ) -> BoxFuture<'_, Result<Vec<Value>, ServiceError>> {
        Box::pin(async { Ok(Vec::new()) })
    }
    fn staging_dir(&self) -> PathBuf {
        self.project.directory.join("media")
    }
    fn stream_audio<'a>(
        &'a self,
        fences: &'a Fences,
        body: Value,
        key: String,
        profile: MediaProfile,
        staging_path: PathBuf,
    ) -> BoxFuture<'a, Result<StreamOutcome, StreamFailure>> {
        Box::pin(async move {
            let headers = [("Idempotency-Key", key)];
            let req = Request::post(&["v1", "media", "audio"], body)
                .map(|r| r.with_headers(&headers))
                .and_then(|r| r.with_media_profile(profile))
                .map_err(|error| StreamFailure {
                    error,
                    generation_id: None,
                })?;
            let deadline = future_deadline();
            let (mut file, mut seen_chunks) = (None::<File>, 0usize);
            let res = send_authorized_stream(
                &self.client,
                "token",
                req,
                || {
                    fences.check_local_at(deadline)?;
                    fences.retain_paid();
                    Ok(())
                },
                |chunk| {
                    if file.is_none() {
                        file =
                            Some(File::create(&staging_path).map_err(|_| errors::unavailable())?);
                    }
                    file.as_mut()
                        .unwrap()
                        .write_all(chunk)
                        .map_err(|_| errors::unavailable())?;
                    self.saw_part_mid_stream
                        .store(staging_path.is_file(), Ordering::Release);
                    if let Some(closed) = &self.close_client_mid_stream {
                        closed.store(true, Ordering::Release);
                    }
                    Ok(())
                },
                || {
                    if self
                        .cancel_after_chunks
                        .is_some_and(|lim| seen_chunks >= lim)
                    {
                        return Err(errors::unavailable());
                    }
                    seen_chunks += 1;
                    Ok(())
                },
            )
            .await?;
            if let Some(f) = file.take() {
                f.sync_all().map_err(|_| StreamFailure {
                    error: errors::unavailable(),
                    generation_id: res.generation_id.clone(),
                })?;
            }
            Ok(res)
        })
    }
    fn probe_staged(
        &self,
        staging_path: PathBuf,
        bytes: u64,
    ) -> BoxFuture<'_, Result<ProbeFacts, ServiceError>> {
        let (fail, duration_ms) = (self.fail_probe, self.probe_duration_ms);
        Box::pin(async move {
            // The real exec-media probe identifies the container from the file extension and
            // answers corrupt_media for a bare `.part` file.
            let typed = staging_path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| matches!(ext, "mp3" | "wav" | "m4a" | "aac" | "aiff"));
            if !staging_path.is_file() || !typed || fail {
                return Err(errors::invalid());
            }
            Ok(ProbeFacts {
                kind: MediaKind::Audio,
                duration_ms,
                width: 0,
                height: 0,
                fps: None,
                has_audio: true,
                vcodec: None,
                acodec: Some("mp3".into()),
                rotation: 0,
                bitrate_kbps: Some(192),
                vfr: false,
                bytes,
            })
        })
    }
    fn save_to_library(&self, staging_path: PathBuf, _meta: StreamMeta) -> BoxFuture<'_, ()> {
        self.saved_to_library
            .store(staging_path.is_file(), Ordering::Release);
        Box::pin(async {})
    }
    fn install_staged(
        &self,
        staging_path: PathBuf,
        meta: StreamMeta,
    ) -> BoxFuture<'_, Result<Media, ServiceError>> {
        let project = self.project.clone();
        Box::pin(async move {
            media_stream::install_stream_with_cap(
                &project,
                &staging_path,
                MediaKind::Audio,
                meta,
                AUDIO_MAX_BYTES,
                || Ok(()),
            )
        })
    }
    fn remember_and_derive(&self, media: Media) -> Result<(), ServiceError> {
        self.derived_peaks.lock().unwrap().push(media.hash);
        Ok(())
    }
}

pub(super) fn ok_fences() -> Fences {
    Fences {
        authorize: Arc::new(|_| Box::pin(async { Ok(()) })),
        local: Arc::new(|_| Ok(())),
        recheck: None,
        retained: Default::default(),
    }
}

pub(super) fn future_deadline() -> Deadline {
    Deadline(Instant::now() + Duration::from_secs(120))
}

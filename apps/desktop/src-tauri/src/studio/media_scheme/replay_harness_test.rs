//! Test harness for leased A/V fast-path replay vs unleased image slow-path parity (SL04).
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use ring::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
use tauri::http::{header, Request, Response, StatusCode};

use super::{
    derived,
    fast_path::{extract_lease_token, is_av_target, serve_av_fast_path, AvWorkerPool},
    ranges, request_target, MAX_RESPONSE_BYTES,
};
use crate::studio::{
    authority::Grant, files::Root, manifest, media_lease::MediaLeaseTable,
    media_registry::MediaRegistry, state::Project,
};

pub(super) struct ReplayHarness {
    pub(super) dir: PathBuf,
    pub(super) project: Arc<Project>,
    pub(super) epoch: Arc<AtomicU64>,
    pub(super) auth_calls: Arc<AtomicUsize>,
    pub(super) leases: Arc<MediaLeaseTable>,
    pub(super) media: Arc<MediaRegistry>,
    pub(super) av_pool: Arc<AvWorkerPool>,
}

impl ReplayHarness {
    pub(super) fn new() -> Self {
        let raw = std::env::temp_dir().join(format!("studio-s16-replay-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&raw).unwrap();
        let dir = raw.canonicalize().unwrap();
        let project = Arc::new(Project {
            id: "cp_11111111-2222-3333-4444-555555555555".to_owned(),
            slug: "canvas".to_owned(),
            root: Root::Saved,
            directory: dir.clone(),
            wiring_dir: dir.clone(),
            blob_dir: dir.clone(),
            grant: Grant {
                thread_id: "thread-s16".to_owned(),
                actor: "person:s16".to_owned(),
                local_epoch: 1,
                account_epoch: 1,
                worktree: dir.clone(),
                roots: vec![dir.to_string_lossy().into_owned()],
                read_only: false,
            },
            generation: AtomicU64::new(1),
            clients: Mutex::new(HashMap::new()),
            saved_hashes: Mutex::new(HashMap::new()),
            media: Mutex::new(HashMap::new()),
            active_generations: AtomicUsize::new(0),
            timeline_write: Arc::new(tokio::sync::Semaphore::new(1)),
            runs: Mutex::new(HashMap::new()),
            touched: Mutex::new(Instant::now()),
            watcher: Mutex::new(None),
        });
        Self {
            dir,
            project,
            epoch: Arc::new(AtomicU64::new(1)),
            auth_calls: Arc::new(AtomicUsize::new(0)),
            leases: MediaLeaseTable::new(),
            media: MediaRegistry::new(),
            av_pool: AvWorkerPool::new(),
        }
    }

    pub(super) fn install_blob(
        &self,
        bytes: &[u8],
        kind: manifest::MediaKind,
        ext: &str,
        mime: &str,
    ) -> String {
        let hash = digest(&SHA1_FOR_LEGACY_USE_ONLY, bytes)
            .as_ref()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        let parent = self.dir.join("media").join(&hash[..2]);
        std::fs::create_dir_all(&parent).unwrap();
        std::fs::write(parent.join(format!("{hash}.{ext}")), bytes).unwrap();
        let (width, height) = if kind == manifest::MediaKind::Audio {
            (0, 0)
        } else {
            (1920, 1080)
        };
        self.project.media.lock().unwrap().insert(
            hash.clone(),
            manifest::Media {
                hash: hash.clone(),
                ext: ext.to_owned(),
                mime: mime.to_owned(),
                bytes: bytes.len() as u64,
                width,
                height,
                source: "imported".to_owned(),
                kind: Some(kind),
                duration_ms: (kind != manifest::MediaKind::Image).then_some(5000),
                fps: (kind == manifest::MediaKind::Video).then_some(30.0),
                has_audio: Some(kind != manifest::MediaKind::Image),
                codec: None,
                rotation: None,
                vfr: None,
                bitrate_kbps: None,
            },
        );
        hash
    }

    /// Simulates `studio_media_lease`: performs ONE daemon authorization call and mints a lease.
    pub(super) fn mint_lease(&self, label: &str, hash: &str) -> String {
        self.auth_calls.fetch_add(1, Ordering::AcqRel);
        let epoch = self.epoch.load(Ordering::Acquire);
        self.leases
            .issue(label, &self.project, hash, epoch)
            .unwrap()
            .0
    }

    /// Routes through the exact A/V fast path vs image slow path (which records 2 daemon auth calls).
    pub(super) async fn handle_get(&self, label: &str, req: Request<Vec<u8>>) -> Response<Vec<u8>> {
        let target = match request_target(label, &req) {
            Ok(target) => target,
            Err(code) => return super::status(code),
        };
        let range = req
            .headers()
            .get(header::RANGE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        if is_av_target(&target) {
            let token = match extract_lease_token(&req) {
                Ok(token) => token,
                Err(code) => return super::status(code),
            };
            let epoch = self.epoch.clone();
            let admitted = self.project.clone();
            return serve_av_fast_path(
                label,
                target,
                range,
                token,
                &self.leases,
                &self.media,
                &self.av_pool,
                move || Ok(epoch.load(Ordering::Acquire)),
                move |verified| {
                    super::require_current_project(
                        &verified.project,
                        verified.project_generation,
                        Ok(admitted.clone()),
                    )
                    .map_err(|_| StatusCode::FORBIDDEN)
                },
            )
            .await
            .unwrap_or_else(super::status);
        }

        let Ok(_permit) = self.media.workers.clone().try_acquire_owned() else {
            return super::status(StatusCode::SERVICE_UNAVAILABLE);
        };
        self.auth_calls.fetch_add(1, Ordering::AcqRel);
        let super::SchemeTarget::Original { hash, ext, .. } = target else {
            return derived::read_derived_response(
                &self.project,
                target.hash(),
                "poster-v1.jpg",
                range.as_deref(),
            )
            .unwrap_or_else(super::status);
        };
        let Ok(media) = self.media.resolve(&self.project, &hash, &ext) else {
            return super::status(StatusCode::FORBIDDEN);
        };
        let size = media.size();
        let requested = range.as_deref().and_then(|r| ranges::parse_range(r, size));
        let (start, end, partial) = match requested {
            Some((s, e)) => (s, e, true),
            None => (
                0,
                size.saturating_sub(1).min(MAX_RESPONSE_BYTES as u64 - 1),
                size > MAX_RESPONSE_BYTES as u64,
            ),
        };
        let bytes = media.read(start, (end - start + 1) as usize).unwrap();
        self.auth_calls.fetch_add(1, Ordering::AcqRel);
        let mut builder = Response::builder()
            .status(if partial {
                StatusCode::PARTIAL_CONTENT
            } else {
                StatusCode::OK
            })
            .header(header::CONTENT_TYPE, media.mime)
            .header(header::CONTENT_LENGTH, bytes.len());
        if partial {
            builder = builder.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
        }
        builder.body(bytes).unwrap()
    }
}

impl Drop for ReplayHarness {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

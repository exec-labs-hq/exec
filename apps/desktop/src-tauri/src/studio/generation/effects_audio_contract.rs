//! Trait contract, MIME mapping, and RAII staging `.part` guard for SL10 audio generation.
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};

use exec_domain::cloud_api::{MediaProfile, StreamFailure, StreamOutcome};
use exec_domain::reliability::ServiceError;
use ring::digest::{Context, SHA1_FOR_LEGACY_USE_ONLY};
use serde_json::Value;

use super::super::fences::{BoxFuture, Fences};
use crate::studio::{
    deadline::Deadline,
    host::errors,
    manifest::{Media, MediaKind, AUDIO_MAX_BYTES},
    media_registry,
    media_stream::StreamMeta,
    video::derive::ProbeFacts,
};

pub(in super::super) struct StagingGuard {
    pub(in super::super) path: PathBuf,
}
impl StagingGuard {
    pub(in super::super) fn new(path: PathBuf) -> Self {
        Self { path }
    }
}
impl Drop for StagingGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

pub(in super::super) fn audio_ext_for_content_type(
    content_type: &str,
) -> Result<&'static str, ServiceError> {
    let mime = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match mime.as_str() {
        "audio/mpeg" | "audio/mp3" => Ok("mp3"),
        "audio/wav" | "audio/x-wav" | "audio/wave" => Ok("wav"),
        "audio/mp4" | "audio/m4a" | "audio/x-m4a" => Ok("m4a"),
        "audio/aac" | "audio/x-aac" => Ok("aac"),
        "audio/aiff" | "audio/x-aiff" => Ok("aiff"),
        _ => Err(ServiceError::new(
            "invalid_audio_response",
            "The audio service returned an unreadable file. Try again.",
            false,
        )),
    }
}

pub(in super::super) trait AudioEffects: Send + Sync {
    fn host(
        &self,
        op: &'static str,
        args: Value,
        deadline: Deadline,
    ) -> BoxFuture<'_, Result<Value, ServiceError>>;
    fn fail(&self, args: Value, grace: Deadline) -> BoxFuture<'_, Result<Value, ServiceError>>;
    fn read_audio_refs(
        &self,
        refs: Vec<(String, String)>,
    ) -> BoxFuture<'_, Result<Vec<Value>, ServiceError>>;
    fn staging_dir(&self) -> PathBuf;
    fn stream_audio<'a>(
        &'a self,
        fences: &'a Fences,
        body: Value,
        idempotency_key: String,
        profile: MediaProfile,
        staging_path: PathBuf,
    ) -> BoxFuture<'a, Result<StreamOutcome, StreamFailure>>;
    fn probe_staged(
        &self,
        staging_path: PathBuf,
        bytes: u64,
    ) -> BoxFuture<'_, Result<ProbeFacts, ServiceError>>;
    fn save_to_library(&self, staging_path: PathBuf, meta: StreamMeta) -> BoxFuture<'_, ()> {
        let _ = (staging_path, meta);
        Box::pin(async {})
    }
    fn install_staged(
        &self,
        staging_path: PathBuf,
        meta: StreamMeta,
    ) -> BoxFuture<'_, Result<Media, ServiceError>>;
    fn remember_and_derive(&self, media: Media) -> Result<(), ServiceError>;
}

pub(in super::super) fn build_library_media(
    path: &Path,
    meta: &StreamMeta,
) -> Result<Media, ServiceError> {
    let mime = media_registry::mime(&meta.ext).ok_or_else(errors::invalid)?;
    let mut file = File::open(path).map_err(|_| errors::invalid())?;
    let mut hasher = Context::new(&SHA1_FOR_LEGACY_USE_ONLY);
    let mut buf = vec![0_u8; 64 * 1024];
    let mut bytes: u64 = 0;
    loop {
        let n = file.read(&mut buf).map_err(|_| errors::invalid())?;
        if n == 0 {
            break;
        }
        bytes = bytes.saturating_add(n as u64);
        if bytes > AUDIO_MAX_BYTES {
            return Err(errors::too_large());
        }
        hasher.update(&buf[..n]);
    }
    if bytes == 0 {
        return Err(errors::invalid());
    }
    let hash: String = hasher
        .finish()
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    Ok(Media {
        hash,
        ext: meta.ext.clone(),
        mime: mime.to_owned(),
        bytes,
        width: 0,
        height: 0,
        source: "generated".into(),
        kind: Some(MediaKind::Audio),
        duration_ms: meta.duration_ms,
        fps: None,
        has_audio: Some(true),
        codec: meta.codec.clone(),
        rotation: None,
        vfr: None,
        bitrate_kbps: meta.bitrate_kbps,
    })
}

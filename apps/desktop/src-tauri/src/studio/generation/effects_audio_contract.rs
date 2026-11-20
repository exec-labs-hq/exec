//! Trait contract, MIME mapping, and RAII staging `.part` guard for SL10 audio generation.
use std::path::PathBuf;

use exec_domain::cloud_api::{MediaProfile, StreamFailure, StreamOutcome};
use exec_domain::reliability::ServiceError;
use serde_json::Value;

use super::super::fences::BoxFuture;
use crate::studio::{
    deadline::Deadline, manifest::Media, media_stream::StreamMeta, video::derive::ProbeFacts,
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
    fn stream_audio(
        &self,
        body: Value,
        idempotency_key: String,
        profile: MediaProfile,
        staging_path: PathBuf,
    ) -> BoxFuture<'_, Result<StreamOutcome, StreamFailure>>;
    fn probe_staged(
        &self,
        staging_path: PathBuf,
        bytes: u64,
    ) -> BoxFuture<'_, Result<ProbeFacts, ServiceError>>;
    fn install_staged(
        &self,
        staging_path: PathBuf,
        meta: StreamMeta,
    ) -> BoxFuture<'_, Result<Media, ServiceError>>;
    fn remember_and_derive(&self, media: Media) -> Result<(), ServiceError>;
}

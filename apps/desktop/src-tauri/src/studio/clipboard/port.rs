//! The effects Copy and Paste need, behind one trait so ordering and deadlines test without a host.
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::Value;

use super::pasteboard::{self, Snapshot};
use crate::studio::{file_job::FileJob, manifest, media_files};

pub(super) trait Port {
    fn project_id(&self) -> &str;
    fn client_id(&self) -> &str;
    fn actor(&self) -> &str;
    /// Authority, cancellation and deadline, repeated before every effect.
    async fn check(&self) -> Result<(), ServiceError>;
    async fn call(&self, op: &str, args: Value) -> Result<Value, ServiceError>;
    async fn install(&self, bytes: Vec<u8>) -> Result<manifest::Media, ServiceError>;
    /// Called after `media.register` succeeded, as the import owner does.
    fn remember(&self, media: manifest::Media) -> Result<(), ServiceError>;
    async fn read_pasteboard(&self) -> Result<Snapshot, ServiceError>;
    async fn write_pasteboard(&self, html: String, text: String) -> Result<(), ServiceError>;
}

pub(super) struct JobPort {
    pub(super) job: Arc<FileJob>,
    pub(super) client: String,
}

impl Port for JobPort {
    fn project_id(&self) -> &str {
        &self.job.project.id
    }
    fn client_id(&self) -> &str {
        &self.client
    }
    fn actor(&self) -> &str {
        &self.job.operation.grant.actor
    }
    async fn check(&self) -> Result<(), ServiceError> {
        self.job.check().await
    }
    async fn call(&self, op: &str, args: Value) -> Result<Value, ServiceError> {
        self.job.call(op, args).await
    }
    async fn install(&self, bytes: Vec<u8>) -> Result<manifest::Media, ServiceError> {
        self.job
            .blocking(move |job| media_files::install(&job.project, &bytes, || job.check_effect()))
            .await
    }
    fn remember(&self, media: manifest::Media) -> Result<(), ServiceError> {
        self.job
            .project
            .media
            .lock()
            .map_err(|_| crate::studio::host::errors::unavailable())?
            .insert(media.hash.clone(), media);
        Ok(())
    }
    async fn read_pasteboard(&self) -> Result<Snapshot, ServiceError> {
        self.job.blocking(|_| pasteboard::read()).await
    }
    async fn write_pasteboard(&self, html: String, text: String) -> Result<(), ServiceError> {
        self.job
            .blocking(move |_| pasteboard::write(&html, &text))
            .await
    }
}

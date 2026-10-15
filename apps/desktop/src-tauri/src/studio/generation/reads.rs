//! The reads that precede a begin (contracts 13.4 and 13.9): the retry source record, the fresh
//! catalog and the saved choice, behind one private seam so the resolution is testable with fakes.

use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::catalog::{self, Loaded, Resolved, Saved};
use super::fences::BoxFuture;
use super::request::{from_source, parse, retry_error, Parsed, Start};
use super::settings;
use crate::studio::{
    deadline::Deadline,
    state::{Project, StudioState},
};

pub(in crate::studio) trait Reads: Send + Sync {
    /// Host `generation.retry_source`: read-only, changes nothing.
    fn retry_source(
        &self,
        failed: &str,
        deadline: Deadline,
    ) -> BoxFuture<'_, Result<Value, ServiceError>>;
    /// The fresh authenticated catalog; an offline picker copy never authorizes a purchase.
    fn catalog(&self, deadline: Deadline) -> BoxFuture<'_, Result<Loaded, ServiceError>>;
    fn saved(&self, deadline: Deadline) -> BoxFuture<'_, Result<Saved, ServiceError>>;
}

pub(in crate::studio) struct LiveReads {
    pub(in crate::studio) state: Arc<StudioState>,
    pub(in crate::studio) project: Arc<Project>,
    pub(in crate::studio) epoch: u64,
}

impl Reads for LiveReads {
    fn retry_source(
        &self,
        failed: &str,
        deadline: Deadline,
    ) -> BoxFuture<'_, Result<Value, ServiceError>> {
        let args = json!({"projectId":self.project.id,"generationId":failed});
        Box::pin(async move {
            crate::studio::commands::call(
                &self.state,
                &self.project,
                "generation.retry_source",
                args,
                deadline,
            )
            .await
        })
    }
    fn catalog(&self, deadline: Deadline) -> BoxFuture<'_, Result<Loaded, ServiceError>> {
        Box::pin(catalog::load(&self.state, self.epoch, deadline))
    }
    fn saved(&self, deadline: Deadline) -> BoxFuture<'_, Result<Saved, ServiceError>> {
        Box::pin(settings::saved(&self.state, &self.project, deadline))
    }
}

/// The validated request: parsed for a fresh start, read from the failed record for a retry.
pub(in crate::studio) async fn source(
    reads: &dyn Reads,
    start: &Start,
    deadline: Deadline,
) -> Result<Parsed, ServiceError> {
    match start {
        Start::Fresh(request) => {
            let (wire, count) = parse(request)?;
            Ok(Parsed {
                wire,
                count,
                retry_of: None,
            })
        }
        Start::Retry(failed) => {
            let reply = reads
                .retry_source(failed, deadline)
                .await
                .map_err(retry_error)?;
            from_source(&reply, failed)
        }
    }
}

/// The fresh catalog resolution BEFORE begin. A retry resolves only its recorded model and
/// parameters and ignores the saved choice, so an unavailable model never becomes another one.
pub(in crate::studio) async fn resolve(
    reads: &dyn Reads,
    parsed: &Parsed,
    deadline: Deadline,
) -> Result<Resolved, ServiceError> {
    let loaded = reads.catalog(deadline).await?;
    let saved = if parsed.retry_of.is_some() {
        Saved::default()
    } else {
        reads.saved(deadline).await?
    };
    let wire = &parsed.wire;
    let refs = wire.refs.as_ref().map_or(0, Vec::len);
    let params = wire.params.clone().unwrap_or_default();
    let mode = wire.mode.as_deref().unwrap_or("create");
    catalog::resolve(
        &loaded.catalog,
        wire.model.as_deref(),
        &saved,
        mode,
        refs,
        &params,
    )
}

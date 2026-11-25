//! The reads that precede a begin (contracts 13.4, 13.9, SL10): the retry source record,
//! the fresh per-kind catalog, and the project's saved choice + active person chips.

use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::catalog::{self, Loaded, PersonChips, Resolved, Saved};
use super::fences::BoxFuture;
use super::request::{from_source, parse, retry_error, Parsed, Start};
use super::settings;
use crate::studio::{
    deadline::Deadline,
    state::{Project, StudioState},
};

pub(in crate::studio) trait Reads: Send + Sync {
    fn retry_source(
        &self,
        failed: &str,
        deadline: Deadline,
    ) -> BoxFuture<'_, Result<Value, ServiceError>>;

    fn catalog(&self, deadline: Deadline) -> BoxFuture<'_, Result<Loaded, ServiceError>>;

    fn saved(&self, deadline: Deadline) -> BoxFuture<'_, Result<Saved, ServiceError>>;

    fn catalog_kind(
        &self,
        kind: &str,
        deadline: Deadline,
    ) -> BoxFuture<'_, Result<Loaded, ServiceError>> {
        let _ = kind;
        self.catalog(deadline)
    }

    fn saved_kind(
        &self,
        kind: &str,
        deadline: Deadline,
    ) -> BoxFuture<'_, Result<(Saved, PersonChips), ServiceError>> {
        let _ = kind;
        let fut = self.saved(deadline);
        Box::pin(async move { Ok((fut.await?, PersonChips::default())) })
    }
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
    fn catalog_kind(
        &self,
        kind: &str,
        deadline: Deadline,
    ) -> BoxFuture<'_, Result<Loaded, ServiceError>> {
        let kind = kind.to_owned();
        Box::pin(async move { catalog::load_kind(&self.state, &kind, self.epoch, deadline).await })
    }
    fn saved_kind(
        &self,
        kind: &str,
        deadline: Deadline,
    ) -> BoxFuture<'_, Result<(Saved, PersonChips), ServiceError>> {
        let kind = kind.to_owned();
        Box::pin(async move {
            settings::saved_for_kind(&self.state, &self.project, &kind, deadline).await
        })
    }
}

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

pub(in crate::studio) async fn resolve(
    reads: &dyn Reads,
    parsed: &Parsed,
    deadline: Deadline,
) -> Result<Resolved, ServiceError> {
    let kind = parsed.wire.media_kind();
    let loaded = reads.catalog_kind(kind, deadline).await?;
    let (saved, chips) = if parsed.retry_of.is_some() {
        (Saved::default(), PersonChips::default())
    } else {
        reads.saved_kind(kind, deadline).await?
    };
    let wire = &parsed.wire;
    let refs = wire.refs.as_ref().map_or(0, Vec::len);
    let params = wire.params.clone().unwrap_or_default();
    let mode = wire.mode.as_deref().unwrap_or("create");
    catalog::resolve_for_kind(
        kind,
        &loaded.catalog,
        wire.model.as_deref(),
        &saved,
        &chips,
        mode,
        refs,
        &params,
    )
}

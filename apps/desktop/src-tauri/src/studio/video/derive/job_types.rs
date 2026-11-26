//! Event, job, runner, and live-hash callback types for `DeriveWorker`.
use std::collections::HashSet;
use std::fmt;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;

use serde::Serialize;

use super::super::store::{DeriveRecipe, DeriveState};
use crate::studio::video::job::cancel::CancelToken;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeriveEvent {
    pub project_id: String,
    pub hash: String,
    pub recipe: DeriveRecipe,
    pub state: DeriveState,
}

pub type LiveHashesCallback = Arc<dyn Fn() -> HashSet<String> + Send + Sync>;

#[derive(Clone)]
pub struct DeriveJob {
    pub project_id: String,
    pub derived_root: PathBuf,
    pub source_path: PathBuf,
    pub hash: String,
    pub recipe: DeriveRecipe,
    pub cap_bytes: u64,
    pub referenced_hashes: Arc<HashSet<String>>,
    pub live_hashes: Option<LiveHashesCallback>,
}

impl fmt::Debug for DeriveJob {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DeriveJob")
            .field("project_id", &self.project_id)
            .field("derived_root", &self.derived_root)
            .field("source_path", &self.source_path)
            .field("hash", &self.hash)
            .field("recipe", &self.recipe)
            .field("cap_bytes", &self.cap_bytes)
            .field("referenced_hashes", &self.referenced_hashes)
            .field("has_live_hashes", &self.live_hashes.is_some())
            .finish()
    }
}

#[derive(Clone, Debug)]
pub struct DeriveRunError {
    pub stderr_tail: String,
}

pub type DeriveFuture = Pin<Box<dyn Future<Output = Result<(), DeriveRunError>> + Send>>;

pub trait DeriveRunner: Send + Sync {
    fn run(&self, job: &DeriveJob, cancel: CancelToken) -> DeriveFuture;
}

pub type DeriveEventSink = Arc<dyn Fn(DeriveEvent) + Send + Sync>;

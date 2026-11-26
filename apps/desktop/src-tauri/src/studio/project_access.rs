//! Shared checked native open/create; caller-specific authority fences remain native.
mod create;
mod editor_placement;
mod font_observation;
mod open;
mod opening_observation;
mod owner;

pub(crate) use create::create_checked;
pub(crate) use font_observation::FontObservation;
pub(crate) use open::{open_checked, open_checked_with_identity};
pub(crate) use opening_observation::OpeningObservation;
use owner::require_owner;

use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use serde::Serialize;
use serde_json::{json, Value};

use super::{
    authority::Grant,
    deadline::Deadline,
    files,
    host::errors,
    manifest,
    state::{Project, StudioState},
    watcher,
};

pub(crate) struct OpenTarget<'a> {
    pub(crate) root: files::Root,
    pub(crate) slug: &'a str,
    pub(crate) editor_project_id: Option<&'a str>,
    pub(crate) observation: &'a mut OpeningObservation,
}

pub(crate) struct OpenedProject {
    pub(crate) project: Arc<Project>,
    pub(crate) value: Value,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreatedProject {
    pub(crate) project_id: String,
    pub(crate) slug: String,
    pub(crate) dir_label: String,
    pub(crate) draft: bool,
}

//! One bounded local-font scan. Source paths and collection indices stay native.
mod cache;
mod replay;
mod scan;
mod scan_job;
mod scan_source;
mod source_cache;
#[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
pub(crate) use scan_job::FontScan;
#[cfg(test)]
use scan_job::ScanJob;
use scan_job::ScanJobSlot;
#[cfg(test)]
use scan_job::ScanResult;
#[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
mod scan_phase_observation;
mod sfnt;
#[cfg(test)]
mod sha_compatibility_tests;

use std::path::{Path, PathBuf};
use std::sync::Arc;
#[cfg(test)]
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
#[cfg(test)]
use tokio::sync::Notify;

use super::project_access::FontObservation;
use super::{
    checked_file::CheckedFile,
    deadline::Deadline,
    host::{errors, Connection},
    host_bridge::HostBridge,
    state::StudioState,
};

pub(crate) struct FontFile {
    id: String,
    file: String,
    family: String,
    style: String,
}
pub(crate) struct ScannedFonts {
    pub(crate) directory: PathBuf,
    pub(crate) files: Vec<FontFile>,
    pub(crate) families: Value,
}
pub(crate) struct FontCatalog {
    cache_dir: PathBuf,
    scan_job: Arc<ScanJobSlot>,
    installed: tokio::sync::Mutex<Option<u64>>,
}

impl FontCatalog {
    pub(crate) fn new(cache_dir: PathBuf) -> Arc<Self> {
        Arc::new(Self {
            cache_dir,
            scan_job: Arc::new(ScanJobSlot::new()),
            installed: tokio::sync::Mutex::new(None),
        })
    }

    pub(crate) async fn list(
        &self,
        deadline: Deadline,
        io: Arc<tokio::sync::Semaphore>,
    ) -> Result<Value, ServiceError> {
        Ok(json!({"families":self.get(deadline,io, &mut FontObservation::inert()).await?.families}))
    }

    pub(crate) async fn bytes(
        &self,
        font_id: &str,
        deadline: Deadline,
        io: Arc<tokio::sync::Semaphore>,
    ) -> Result<Value, ServiceError> {
        let scanned = self
            .get(deadline, io.clone(), &mut FontObservation::inert())
            .await?;
        let file = scanned
            .files
            .iter()
            .find(|entry| entry.id == font_id)
            .ok_or_else(|| ServiceError::new("not_found", "This font is unavailable.", false))?
            .file
            .clone();
        let directory = scanned.directory.clone();
        let permit = tokio::time::timeout(
            deadline.remaining(Duration::from_secs(42))?,
            io.acquire_owned(),
        )
        .await
        .map_err(|_| errors::timeout())?
        .map_err(|_| errors::unavailable())?;
        let bytes = tokio::time::timeout(
            deadline.remaining(Duration::from_secs(42))?,
            tauri::async_runtime::spawn_blocking(move || {
                let _permit = permit;
                let admitted =
                    CheckedFile::open(&directory, Path::new(&file), sfnt::MAX_FACE_BYTES, None)?;
                let bytes = admitted.read(sfnt::MAX_FACE_BYTES)?;
                if crate::studio::exchange_marker::digest(&bytes)
                    != file.strip_suffix(".sfnt").ok_or_else(errors::invalid)?
                {
                    return Err(errors::invalid());
                }
                Ok::<_, ServiceError>(bytes)
            }),
        )
        .await
        .map_err(|_| errors::timeout())?
        .map_err(|_| errors::unavailable())??;
        Ok(json!({"bytes":base64::engine::general_purpose::STANDARD.encode(bytes)}))
    }

    async fn prepare(
        &self,
        host: &Arc<HostBridge>,
        epoch: u64,
        deadline: Deadline,
        io: Arc<tokio::sync::Semaphore>,
        observation: &mut FontObservation,
    ) -> Result<(Arc<Connection>, Arc<ScannedFonts>), ServiceError> {
        let _lease = host.lease();
        let host_timer = observation.timer();
        let font_timer = observation.timer();
        let ((connection, host_ms), (scanned, font_ms)) = tokio::try_join!(
            async {
                let result = host.ensure(epoch, deadline).await?;
                Ok::<_, ServiceError>((result, host_timer.elapsed()))
            },
            async {
                let result = self.get(deadline, io, observation).await?;
                Ok::<_, ServiceError>((result, font_timer.elapsed()))
            }
        )?;
        observation.host_finished(host_ms);
        observation.font_finished(font_ms);
        Ok((connection, scanned))
    }

    pub(crate) async fn install(
        &self,
        state: &Arc<StudioState>,
        epoch: u64,
        deadline: Deadline,
    ) -> Result<(), ServiceError> {
        self.install_observed(state, epoch, deadline, &mut FontObservation::inert())
            .await
    }

    pub(crate) async fn install_observed(
        &self,
        state: &Arc<StudioState>,
        epoch: u64,
        deadline: Deadline,
        observation: &mut FontObservation,
    ) -> Result<(), ServiceError> {
        let _lease = state.host.lease();
        let mut installed = tokio::time::timeout(
            deadline.remaining(Duration::from_secs(42))?,
            self.installed.lock(),
        )
        .await
        .map_err(|_| errors::timeout())?;
        state.require_epoch(epoch)?;
        if installed
            .is_some_and(|generation| state.host.current_connection(epoch, generation).is_some())
        {
            observation.reused();
            return Ok(());
        }
        let (connection, scanned) = self
            .prepare(&state.host, epoch, deadline, state.io.clone(), observation)
            .await?;
        let generation = connection.generation;
        if *installed == Some(generation) {
            observation.reused();
            return Ok(());
        }
        let manifest_timer = observation.timer();
        let manifest_owner = scanned.clone();
        let manifest = state
            .blocking(deadline, Duration::from_secs(42), move || {
                manifest(&manifest_owner)
            })
            .await?;
        let prepared = state
            .blobs
            .send_font_manifest(
                scanned,
                connection.clone(),
                state.host.next_request_id()?,
                manifest,
                deadline,
                state.io.clone(),
            )
            .await?;
        state.require_epoch(epoch)?;
        if state.host.generation() != generation {
            return Err(errors::unavailable());
        }
        prepared.dispatch()?.wait().await?;
        state.require_epoch(epoch)?;
        if state.host.generation() != generation
            || !connection.alive.load(std::sync::atomic::Ordering::Acquire)
        {
            return Err(errors::unavailable());
        }
        *installed = Some(generation);
        observation.manifest_finished(manifest_timer.elapsed());
        Ok(())
    }
}

#[cfg(test)]
mod opening_tests;
#[cfg(test)]
mod startup_tests;

fn manifest(scanned: &ScannedFonts) -> Result<Value, ServiceError> {
    let families=scanned.families.as_array().ok_or_else(errors::invalid)?.iter()
        .map(|family|Ok(json!({"family":family["family"],"styles":family["styles"].as_array()
            .ok_or_else(errors::invalid)?.iter().map(|style|style["name"].clone()).collect::<Vec<_>>() })))
        .collect::<Result<Vec<_>,ServiceError>>()?;
    let files = scanned
        .files
        .iter()
        .map(|entry| {
            json!({"fontId":entry.id,"file":entry.file,
        "family":entry.family,"style":entry.style,"faceIndex":0})
        })
        .collect::<Vec<_>>();
    Ok(json!({"fontDir":scanned.directory,"families":families,"files":files}))
}

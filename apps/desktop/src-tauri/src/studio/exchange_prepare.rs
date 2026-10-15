use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tokio::sync::OwnedSemaphorePermit;

use super::{
    blobs::BlobExchange,
    deadline::Deadline,
    exchange_call::PreparedCall,
    exchange_file::OwnedFile,
    exchange_marker::{self, Marker},
    exchange_record::{Phase, Record, State},
    exchange_serialization,
    fonts::ScannedFonts,
    host::{errors, Connection},
    state::Project,
};

pub(super) struct Input {
    pub(super) owner: Arc<BlobExchange>,
    pub(super) project: Option<Arc<Project>>,
    pub(super) fonts: Option<Arc<ScannedFonts>>,
    pub(super) directory: PathBuf,
    pub(super) connection: Arc<Connection>,
    pub(super) request_id: u64,
    pub(super) operation: String,
    pub(super) value: Value,
    pub(super) deadline: Deadline,
}

pub(super) fn prepare(
    input: Input,
    capacity: OwnedSemaphorePermit,
) -> Result<PreparedCall, ServiceError> {
    let Input {
        owner,
        project,
        fonts,
        directory,
        connection,
        request_id,
        operation,
        value,
        deadline,
    } = input;
    let duration = deadline.remaining(Duration::from_secs(30))?;
    if let Some(project) = &project {
        exchange_marker::require_project(project, &connection)?;
    } else if !connection.alive.load(std::sync::atomic::Ordering::Acquire) {
        return Err(errors::unavailable());
    }
    let frame_bytes = exchange_serialization::frame_bytes(
        request_id,
        &operation,
        &value,
        duration.as_millis().min(30_000) as u64,
    )?;
    let mut prepared = PreparedCall {
        exchange: owner.clone(),
        project: project.clone(),
        fonts: fonts.clone(),
        connection: connection.clone(),
        request_id,
        operation,
        value: Some(value),
        deadline,
        file: None,
    };
    if frame_bytes <= exchange_marker::MAX_FRAME {
        return Ok(prepared);
    }
    let value = prepared.value.as_ref().ok_or_else(errors::invalid)?;
    let bytes = if fonts.is_some() {
        exchange_serialization::bytes(
            &json!({"families":value.get("families").ok_or_else(errors::invalid)?,
            "files":value.get("files").ok_or_else(errors::invalid)?}),
        )?
    } else {
        exchange_serialization::bytes(value)?
    };
    if bytes.is_empty() || bytes.len() > exchange_marker::MAX_BYTES {
        return Err(errors::too_large());
    }
    deadline.remaining(Duration::from_secs(30))?;
    let name = uuid::Uuid::new_v4().to_string();
    let sha256 = exchange_marker::digest(&bytes);
    let marker = if let Some(project) = &project {
        serde_json::to_value(Marker {
            file: name.clone(),
            project_id: project.id.clone(),
            bytes: bytes.len(),
            sha256,
        })
        .map_err(|_| errors::invalid())?
    } else {
        json!({"fontDir":directory,"manifest":{"file":name,"bytes":bytes.len(),"sha256":sha256}})
    };
    let file = OwnedFile::create(&directory, Path::new(&name), &bytes)?;
    let row = Arc::new(Record {
        id: name.clone(),
        file,
        project,
        fonts,
        connection,
        state: Mutex::new(State {
            phase: Phase::Prepared,
            sender: None,
            result: None,
        }),
        capacity: Mutex::new(Some(capacity)),
    });
    owner
        .records
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .insert(name, row.clone());
    prepared.file = Some(row);
    prepared.value = Some(marker);
    Ok(prepared)
}

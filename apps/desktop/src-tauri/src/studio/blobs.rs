//! One bounded file pool. Project authority is the retained native Project itself.
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use exec_domain::reliability::ServiceError;
use serde_json::Value;
use tokio::sync::{Notify, Semaphore};

pub(crate) use super::exchange_call::{PreparedCall, PreparedFontCall};
use super::{
    deadline::Deadline,
    exchange_marker,
    exchange_prepare::{self, Input},
    exchange_record::Record,
    fonts::ScannedFonts,
    host::{errors, Connection},
    state::Project,
};

#[cfg(test)]
type ReceiveHook = Arc<dyn Fn(&Arc<Project>, &Arc<Connection>) + Send + Sync>;

pub(crate) struct BlobExchange {
    pub(super) capacity: Arc<Semaphore>,
    pub(super) io: Arc<Semaphore>,
    pub(super) records: Mutex<HashMap<String, Arc<Record>>>,
    pub(super) wake: Arc<Notify>,
    #[cfg(test)]
    pub(super) receive_hook: Mutex<Option<ReceiveHook>>,
}

pub(crate) struct SendRequest<'a> {
    pub(crate) request_id: u64,
    pub(crate) operation: &'a str,
    pub(crate) value: Value,
}

impl BlobExchange {
    pub(crate) fn new(io: Arc<Semaphore>) -> Arc<Self> {
        let exchange = Arc::new(Self {
            capacity: Arc::new(Semaphore::new(16)),
            io,
            records: Mutex::new(HashMap::new()),
            wake: Arc::new(Notify::new()),
            #[cfg(test)]
            receive_hook: Mutex::new(None),
        });
        super::exchange_cleanup::start(Arc::downgrade(&exchange), exchange.wake.clone());
        exchange
    }

    pub(crate) async fn send(
        self: &Arc<Self>,
        project: Arc<Project>,
        connection: Arc<Connection>,
        request: SendRequest<'_>,
        deadline: Deadline,
        io: Arc<Semaphore>,
    ) -> Result<PreparedCall, ServiceError> {
        exchange_marker::require_project(&project, &connection)?;
        let input = Input {
            owner: self.clone(),
            directory: project.blob_dir.clone(),
            project: Some(project),
            fonts: None,
            connection,
            request_id: request.request_id,
            operation: request.operation.to_owned(),
            value: request.value,
            deadline,
        };
        self.prepare(input, io).await
    }

    pub(crate) async fn send_font_manifest(
        self: &Arc<Self>,
        fonts: Arc<ScannedFonts>,
        connection: Arc<Connection>,
        request_id: u64,
        value: Value,
        deadline: Deadline,
        io: Arc<Semaphore>,
    ) -> Result<PreparedFontCall, ServiceError> {
        let directory = fonts.directory.to_str().ok_or_else(errors::invalid)?;
        if value.get("fontDir").and_then(Value::as_str) != Some(directory)
            || value.get("families").is_none()
            || value.get("files").is_none()
        {
            return Err(errors::invalid());
        }
        let input = Input {
            owner: self.clone(),
            directory: fonts.directory.clone(),
            project: None,
            fonts: Some(fonts),
            connection,
            request_id,
            operation: "fonts.set".to_owned(),
            value,
            deadline,
        };
        self.prepare(input, io).await.map(PreparedFontCall)
    }

    async fn prepare(
        self: &Arc<Self>,
        input: Input,
        io: Arc<Semaphore>,
    ) -> Result<PreparedCall, ServiceError> {
        if !Arc::ptr_eq(&io, &self.io) {
            return Err(errors::invalid());
        }
        let capacity = self
            .capacity
            .clone()
            .try_acquire_owned()
            .map_err(|_| errors::busy())?;
        let io = io.try_acquire_owned().map_err(|_| errors::busy())?;
        let deadline = input.deadline;
        let work = tauri::async_runtime::spawn_blocking(move || {
            let _io = io;
            exchange_prepare::prepare(input, capacity)
        });
        tokio::time::timeout(deadline.remaining(Duration::from_secs(42))?, work)
            .await
            .map_err(|_| errors::timeout())?
            .map_err(|_| errors::unavailable())?
    }

    pub(crate) async fn receive(
        self: &Arc<Self>,
        project: Arc<Project>,
        connection: Arc<Connection>,
        value: Value,
        deadline: Deadline,
        io: Arc<Semaphore>,
    ) -> Result<Value, ServiceError> {
        self.receive_inner(project, connection, value, deadline, io, None)
            .await
    }

    /// Retains any caller-supplied real-work owner (a file operation's WorkOwner or a
    /// generation's WorkHold) through marker decoding and physical cleanup.
    pub(crate) async fn receive_owned<O: Send + 'static>(
        self: &Arc<Self>,
        project: Arc<Project>,
        connection: Arc<Connection>,
        value: Value,
        deadline: Deadline,
        io: Arc<Semaphore>,
        owner: O,
    ) -> Result<Value, ServiceError> {
        self.receive_inner(
            project,
            connection,
            value,
            deadline,
            io,
            Some(Box::new(owner)),
        )
        .await
    }

    async fn receive_inner(
        self: &Arc<Self>,
        project: Arc<Project>,
        connection: Arc<Connection>,
        value: Value,
        deadline: Deadline,
        io: Arc<Semaphore>,
        owner: Option<Box<dyn Send>>,
    ) -> Result<Value, ServiceError> {
        exchange_marker::require_project(&project, &connection)?;
        if value.get("file").is_none() {
            return Ok(value);
        }
        if !Arc::ptr_eq(&io, &self.io) {
            return Err(errors::invalid());
        }
        let capacity = self
            .capacity
            .clone()
            .try_acquire_owned()
            .map_err(|_| errors::busy())?;
        let io = io.try_acquire_owned().map_err(|_| errors::busy())?;
        #[cfg(test)]
        let hook = self
            .receive_hook
            .lock()
            .map_err(|_| errors::unavailable())?
            .clone();
        let work = tauri::async_runtime::spawn_blocking(move || {
            let (_capacity, _io, _owner) = (capacity, io, owner);
            deadline.remaining(Duration::from_secs(42))?;
            #[cfg(test)]
            if let Some(hook) = hook {
                hook(&project, &connection);
            }
            let value = exchange_marker::read(project, connection, value)?;
            deadline.remaining(Duration::from_secs(42))?;
            Ok(value)
        });
        tokio::time::timeout(deadline.remaining(Duration::from_secs(42))?, work)
            .await
            .map_err(|_| errors::timeout())?
            .map_err(|_| errors::unavailable())?
    }

    pub(crate) async fn reclaim_old(
        self: &Arc<Self>,
        directory: PathBuf,
        deadline: Deadline,
        io: Arc<Semaphore>,
    ) -> Result<(), ServiceError> {
        if !Arc::ptr_eq(&io, &self.io) {
            return Err(errors::invalid());
        }
        // Age is never settlement proof. GC is opportunistic and excludes every exchange owner.
        let Ok(capacity) = self.capacity.clone().try_acquire_many_owned(16) else {
            return Ok(());
        };
        let Ok(io) = io.try_acquire_owned() else {
            return Ok(());
        };
        let work = tauri::async_runtime::spawn_blocking(move || {
            let (_capacity, _io) = (capacity, io);
            reclaim_directory(&directory, deadline)
        });
        tokio::time::timeout(deadline.remaining(Duration::from_secs(42))?, work)
            .await
            .map_err(|_| errors::timeout())?
            .map_err(|_| errors::unavailable())?
    }
}

fn reclaim_directory(directory: &Path, deadline: Deadline) -> Result<(), ServiceError> {
    let chain = super::checked_file::DirectoryChain::capture(directory)?;
    let entries = std::fs::read_dir(directory).map_err(|_| errors::unavailable())?;
    for (index, entry) in entries.enumerate() {
        if index >= 4_096 {
            return Err(errors::busy());
        }
        deadline.remaining(Duration::from_secs(42))?;
        let Ok(entry) = entry else {
            continue;
        };
        let Some(name) = entry
            .file_name()
            .to_str()
            .filter(|name| exchange_marker::uuid_name(name))
            .map(str::to_owned)
        else {
            continue;
        };
        chain.verify()?;
        let admitted = match super::checked_file::CheckedFile::open(
            directory,
            Path::new(&name),
            exchange_marker::MAX_BYTES,
            None,
        ) {
            Ok(file) => file,
            Err(_) => continue,
        };
        let old = admitted
            .path
            .symlink_metadata()
            .ok()
            .and_then(|meta| meta.modified().ok())
            .and_then(|at| SystemTime::now().duration_since(at).ok())
            .is_some_and(|age| age > Duration::from_secs(600));
        if old {
            deadline.remaining(Duration::from_secs(42))?;
            admitted.remove_owned()?;
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "blobs/font_tests.rs"]
mod font_tests;

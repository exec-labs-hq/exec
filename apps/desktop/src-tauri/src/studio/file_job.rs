//! A finite operation retains accepted host and disk work after its waiter departs.
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde_json::Value;

use super::{
    authority,
    deadline::Deadline,
    file_operations::Operation,
    host::{errors, Connection},
    state::{Project, StudioState},
};

pub(super) struct FileJob {
    pub(super) state: Arc<StudioState>,
    pub(super) project: Arc<Project>,
    pub(super) operation: Arc<Operation>,
    pub(super) connection: Arc<Connection>,
    pub(super) deadline: Deadline,
    pub(super) _lease: super::host_bridge::OwnedLease,
}

impl FileJob {
    pub(super) async fn check(&self) -> Result<(), ServiceError> {
        self.operation.check()?;
        self.deadline.remaining(Duration::from_secs(42))?;
        let (current, grant) = authority::project(
            &self.state,
            &self.project.id,
            self.operation.client_id.as_deref(),
            self.deadline,
        )
        .await?;
        authority::same_grant(&self.operation.grant, &grant)?;
        if !Arc::ptr_eq(&current, &self.project) {
            return Err(errors::unavailable());
        }
        self.check_local()
    }

    fn check_local(&self) -> Result<(), ServiceError> {
        self.operation.check()?;
        self.deadline.remaining(Duration::from_secs(42))?;
        let current = self
            .state
            .project(&self.project.id, self.operation.client_id.as_deref())?;
        let connection = self
            .state
            .host
            .current_connection(self.operation.epoch, self.connection.generation)
            .ok_or_else(errors::unavailable)?;
        if !Arc::ptr_eq(&current, &self.project) || !Arc::ptr_eq(&connection, &self.connection) {
            return Err(errors::unavailable());
        }
        Ok(())
    }

    pub(super) async fn call(&self, op: &str, args: Value) -> Result<Value, ServiceError> {
        let retained = super::retained_file_call::RetainedFileCall {
            project: self.project.clone(),
            connection: self.connection.clone(),
            operation: self.operation.clone(),
            blobs: self.state.blobs.clone(),
            io: self.state.io.clone(),
            deadline: self.deadline,
            request_id: self.state.host.next_request_id()?,
        };
        super::retained_file_call::dispatch_file_call_with_owner(
            retained,
            self.state.host.owned_lease(),
            op,
            args,
            || self.check(),
        )
        .await
    }

    pub(super) async fn blocking<T, F>(self: &Arc<Self>, work: F) -> Result<T, ServiceError>
    where
        T: Send + 'static,
        F: FnOnce(&FileJob) -> Result<T, ServiceError> + Send + 'static,
    {
        self.check().await?;
        let owner = self.operation.retain_work()?;
        let io = self
            .state
            .io
            .clone()
            .try_acquire_owned()
            .map_err(|_| errors::busy())?;
        let job = self.clone();
        let task = tauri::async_runtime::spawn_blocking(move || {
            let (_owner, _io) = (owner, io);
            job.check_local()?;
            let result = work(&job)?;
            job.check_local()?;
            Ok(result)
        });
        let result = tokio::select! {
            biased;
            _=self.operation.cancelled()=>Err(errors::unavailable()),
            result=tokio::time::timeout(self.deadline.remaining(Duration::from_secs(42))?,task)=>
                result.map_err(|_|errors::timeout())?.map_err(|_|errors::unavailable())?,
        }?;
        self.check().await?;
        Ok(result)
    }

    pub(super) fn check_effect(&self) -> Result<(), ServiceError> {
        self.check_local()
    }
}

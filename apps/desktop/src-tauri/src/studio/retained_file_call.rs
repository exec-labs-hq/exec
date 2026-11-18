//! Exact finite call path with caller-specific native authority checks preserved.
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde_json::Value;
use tokio::sync::{oneshot, Semaphore};

use super::{
    blobs::BlobExchange,
    deadline::Deadline,
    file_operations::Operation,
    host::{errors, Connection},
    state::Project,
};

pub(super) struct RetainedFileCall {
    pub(super) project: Arc<Project>,
    pub(super) connection: Arc<Connection>,
    pub(super) operation: Arc<Operation>,
    pub(super) blobs: Arc<BlobExchange>,
    pub(super) io: Arc<Semaphore>,
    pub(super) deadline: Deadline,
    pub(super) request_id: u64,
}

pub(super) async fn dispatch_file_call<F, Fut>(
    retained: RetainedFileCall,
    op: &str,
    args: Value,
    before_effect: F,
) -> Result<Value, ServiceError>
where
    F: Fn() -> Fut,
    Fut: Future<Output = Result<(), ServiceError>>,
{
    dispatch_file_call_with_owner(retained, (), op, args, before_effect).await
}

pub(super) async fn dispatch_file_call_with_owner<O, F, Fut>(
    retained: RetainedFileCall,
    extra_owner: O,
    op: &str,
    args: Value,
    before_effect: F,
) -> Result<Value, ServiceError>
where
    O: Send + 'static,
    F: Fn() -> Fut,
    Fut: Future<Output = Result<(), ServiceError>>,
{
    before_effect().await?;
    retained.operation.check()?;
    let owner = (retained.operation.retain_work()?, extra_owner);
    let operation = retained.operation.clone();
    let call = OwnedHostCall {
        project: retained.project,
        connection: retained.connection,
        blobs: retained.blobs,
        io: retained.io,
        deadline: retained.deadline,
        request_id: retained.request_id,
    };
    settle_owned(call, op, args, owner, operation.cancelled(), before_effect).await
}

/// The same accepted-call path for work that has no file Operation. Generation passes its
/// `WorkHold`, so the slot and memory live until the Host settlement and exchanged-file
/// cleanup finish, even if the caller times out. Nothing here ever cancels accepted work.
pub(super) struct OwnedHostCall {
    pub(super) project: Arc<Project>,
    pub(super) connection: Arc<Connection>,
    pub(super) blobs: Arc<BlobExchange>,
    pub(super) io: Arc<Semaphore>,
    pub(super) deadline: Deadline,
    pub(super) request_id: u64,
}

pub(super) async fn dispatch_owned_call<O, F, Fut>(
    call: OwnedHostCall,
    op: &str,
    args: Value,
    owner: O,
    before_effect: F,
) -> Result<Value, ServiceError>
where
    O: Send + 'static,
    F: Fn() -> Fut,
    Fut: Future<Output = Result<(), ServiceError>>,
{
    before_effect().await?;
    settle_owned(
        call,
        op,
        args,
        owner,
        std::future::pending::<()>(),
        before_effect,
    )
    .await
}

async fn settle_owned<O, C, F, Fut>(
    call: OwnedHostCall,
    op: &str,
    args: Value,
    owner: O,
    cancelled: C,
    before_effect: F,
) -> Result<Value, ServiceError>
where
    O: Send + 'static,
    C: Future<Output = ()>,
    F: Fn() -> Fut,
    Fut: Future<Output = Result<(), ServiceError>>,
{
    let duration = call.deadline.remaining(Duration::from_secs(30))?;
    let ticket = call
        .connection
        .request(call.request_id, op, args, duration)?;
    let (sender, reply) = oneshot::channel();
    let OwnedHostCall {
        project,
        connection,
        blobs,
        io,
        deadline,
        ..
    } = call;
    let receipt = super::mcp::work::current();
    tauri::async_runtime::spawn(async move {
        let owner = (owner, receipt);
        let result = super::file_settlement::settle(ticket, &connection).await;
        let result = match result {
            Ok(value) => {
                blobs
                    .receive_owned(project, connection, value, deadline, io, owner)
                    .await
            }
            Err(error) => {
                drop(owner);
                Err(error)
            }
        };
        let _ = sender.send(result);
    });
    let value = tokio::select! {
        biased;
        _=cancelled=>Err(errors::unavailable()),
        result=tokio::time::timeout(duration,reply)=>match result {
            Ok(Ok(result))=>result,
            Ok(Err(_))=>Err(errors::unavailable()),
            Err(_)=>Err(errors::timeout()),
        },
    }?;
    before_effect().await?;
    Ok(value)
}

#[cfg(test)]
mod begin_deadline_tests;
#[cfg(test)]
mod failure_tests;
#[cfg(test)]
mod fixture;
#[cfg(test)]
mod owned_tests;
#[cfg(test)]
mod tests;

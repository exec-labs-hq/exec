//! The accepted ticket owns its stage through revocation, completion and physical cleanup.
use std::future::Future;
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::Value;
use tokio::sync::Semaphore;

use super::{
    duplicate_stage::DuplicateStage,
    file_operations::{Operation, WorkOwner},
    host::{errors, Connection, RequestTicket},
};

pub(super) async fn settle_duplicate_call<F, Fut>(
    stage: Arc<DuplicateStage>,
    ticket: RequestTicket,
    connection: Arc<Connection>,
    operation: Arc<Operation>,
    owner: WorkOwner,
    io: Arc<Semaphore>,
    publish: F,
) -> Result<Value, ServiceError>
where
    F: FnOnce(Arc<DuplicateStage>, Value) -> Fut,
    Fut: Future<Output = Result<Value, ServiceError>>,
{
    let settlement = super::file_settlement::settle(ticket, &connection);
    tokio::pin!(settlement);
    let result = tokio::select! {
        biased;
        _=operation.cancelled()=>{
            // Revocation never implies the accepted host has stopped writing.
            let _=revoke(stage.clone(),io.clone()).await;
            let _=settlement.await;
            Err(errors::unavailable())
        },
        result=&mut settlement=>result,
    };
    let result = match result {
        Ok(value) => match operation.check() {
            Ok(()) => publish(stage.clone(), value).await,
            Err(error) => Err(error),
        },
        Err(error) => Err(error),
    };
    if result.is_err() {
        // The same ticket is now confirmed, or its exact captured process has exited.
        cleanup(stage, io, owner).await?;
    } else {
        // Publish's native closure awaits the actual blocking publication work.
        drop(owner);
    }
    result
}

async fn revoke(stage: Arc<DuplicateStage>, io: Arc<Semaphore>) -> Result<(), ServiceError> {
    let permit = io
        .acquire_owned()
        .await
        .map_err(|_| errors::unavailable())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        stage.revoke()
    })
    .await
    .map_err(|_| errors::unavailable())?
}

async fn cleanup(
    stage: Arc<DuplicateStage>,
    io: Arc<Semaphore>,
    owner: WorkOwner,
) -> Result<(), ServiceError> {
    let permit = io
        .acquire_owned()
        .await
        .map_err(|_| errors::unavailable())?;
    tauri::async_runtime::spawn_blocking(move || {
        let (_owner, _permit) = (owner, permit);
        stage.cleanup_after_settlement()
    })
    .await
    .map_err(|_| errors::unavailable())?
}

#[cfg(test)]
mod fixture;
#[cfg(test)]
mod publish_tests;
#[cfg(test)]
mod tests;

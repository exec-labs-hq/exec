//! One real startup owns boot admission until readiness or confirmed child exit.
use super::*;
use tokio::sync::{oneshot, OwnedMutexGuard};

pub(super) async fn run(
    owner: Arc<HostBridge>,
    epoch: u64,
    generation: u64,
    launch: Launch,
    boot: OwnedMutexGuard<()>,
    deadline: Deadline,
    sender: oneshot::Sender<Result<Arc<Connection>, ServiceError>>,
) {
    let result = start(&owner, epoch, generation, launch, deadline, &sender).await;
    match result {
        Ok(connection) => {
            if sender.is_closed()
                || owner.require(epoch).is_err()
                || deadline.remaining(Duration::from_secs(4)).is_err()
            {
                connection.fail(errors::timeout());
                let _ = sender.send(Err(errors::timeout()));
                retain_until_exit(&connection).await;
            } else {
                owner.started.store(true, Ordering::Release);
                owner.idle.touch();
                (owner.events)(
                    generation,
                    json!({"t":"evt","name":"native.host","data":{"state":"ready"}}),
                );
                if sender.send(Ok(connection.clone())).is_err() {
                    connection.fail(errors::unavailable());
                    retain_until_exit(&connection).await;
                }
            }
        }
        Err(error) => {
            if owner.epoch.load(Ordering::Acquire) == epoch {
                owner.failure(generation);
            }
            let _ = sender.send(Err(error.clone()));
            if let Some(connection) = owner
                .capture_current()
                .filter(|connection| connection.generation == generation)
            {
                connection.fail(error);
                retain_until_exit(&connection).await;
            }
        }
    }
    drop(boot);
}

async fn start(
    owner: &Arc<HostBridge>,
    epoch: u64,
    generation: u64,
    launch: Launch,
    deadline: Deadline,
    sender: &oneshot::Sender<Result<Arc<Connection>, ServiceError>>,
) -> Result<Arc<Connection>, ServiceError> {
    owner.require(epoch)?;
    deadline.remaining(Duration::from_secs(4))?;
    if sender.is_closed() {
        return Err(errors::unavailable());
    }
    let retained = owner.clone();
    let events = owner.events.clone();
    // This await has no detached timeout. The boot owner follows actual blocking spawn.
    let (connection, ready) = tauri::async_runtime::spawn_blocking(move || {
        #[cfg(test)]
        retained.observe_startup(super::startup_hooks::StartupPoint::BeforeSpawn, None);
        Connection::spawn_retained(launch, generation, events, move |connection| {
            *retained
                .current
                .lock()
                .unwrap_or_else(|error| error.into_inner()) =
                Some((connection.clone(), Instant::now()));
            #[cfg(test)]
            retained.observe_startup(
                super::startup_hooks::StartupPoint::Retained,
                Some(connection.clone()),
            );
        })
    })
    .await
    .map_err(|_| errors::unavailable())??;
    owner.require(epoch)?;
    if sender.is_closed() {
        return Err(errors::unavailable());
    }
    tokio::time::timeout(deadline.remaining(Duration::from_secs(4))?, ready)
        .await
        .map_err(|_| errors::timeout())?
        .map_err(|_| errors::unavailable())??;
    owner.require(epoch)?;
    if !connection.is_ready() {
        return Err(errors::unavailable());
    }
    Ok(connection)
}

pub(super) async fn retain_until_exit(connection: &Arc<Connection>) {
    while !connection.has_exited() {
        connection.wait_for_exit(Duration::from_millis(250)).await;
    }
}

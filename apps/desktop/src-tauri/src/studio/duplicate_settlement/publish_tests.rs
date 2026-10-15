//! Production settlement awaits the real native publication closure and its blocking work.
use std::fs;
use std::sync::mpsc;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tokio::sync::Semaphore;

use super::fixture::Fixture;
use super::settle_duplicate_call;
use crate::studio::{duplicate_stage::DuplicateStage, file_operations::Operation, host::errors};

struct Gate {
    reached: tokio::sync::oneshot::Receiver<()>,
    release: Option<mpsc::Sender<()>>,
}

struct Publication {
    operation: Arc<Operation>,
    io: Arc<Semaphore>,
    reached: tokio::sync::oneshot::Sender<()>,
    wait: mpsc::Receiver<()>,
}

impl Gate {
    fn new(operation: Arc<Operation>, io: Arc<Semaphore>) -> (Self, Publication) {
        let (reached, observed) = tokio::sync::oneshot::channel();
        let (release, wait) = mpsc::channel();
        (
            Self {
                reached: observed,
                release: Some(release),
            },
            Publication {
                operation,
                io,
                reached,
                wait,
            },
        )
    }

    async fn reached(&mut self) {
        tokio::time::timeout(Duration::from_secs(4), &mut self.reached)
            .await
            .unwrap()
            .unwrap();
    }

    fn release(&mut self) {
        if let Some(release) = self.release.take() {
            let _ = release.send(());
        }
    }
}

impl Drop for Gate {
    fn drop(&mut self) {
        self.release();
    }
}

impl Publication {
    async fn publish(
        self,
        stage: Arc<DuplicateStage>,
        value: Value,
    ) -> Result<Value, ServiceError> {
        if value != json!({"projectId":"cp_copy", "slug":"copy"}) {
            return Err(errors::invalid());
        }
        let permit = self
            .io
            .acquire_owned()
            .await
            .map_err(|_| errors::unavailable())?;
        // This is the actual native stage publisher, with a gate before the disk effect.
        tauri::async_runtime::spawn_blocking(move || {
            let _permit = permit;
            let _ = self.reached.send(());
            self.wait
                .recv_timeout(Duration::from_secs(5))
                .map_err(|_| errors::timeout())?;
            self.operation.check()?;
            stage.publish("copy")?;
            Ok(value)
        })
        .await
        .map_err(|_| errors::unavailable())?
    }
}

#[tokio::test]
async fn correlated_success_keeps_capacity_until_actual_native_publication_finishes() {
    let fixture = Arc::new(Fixture::new().await);
    let (stage, operation, id, ticket) = fixture.duplicate();
    let owner = operation.retain_work().unwrap();
    let (mut gate, publication) = Gate::new(operation.clone(), fixture.io.clone());
    let connection = fixture.connection.clone();
    let io = fixture.io.clone();
    let retained_stage = stage.clone();
    let retained_operation = operation.clone();
    let task = tokio::spawn(async move {
        settle_duplicate_call(
            retained_stage,
            ticket,
            connection,
            retained_operation,
            owner,
            io,
            move |stage, value| publication.publish(stage, value),
        )
        .await
    });
    fixture.accepted(id).await;
    let fillers = (0..15).map(|_| fixture.operation()).collect::<Vec<_>>();
    fixture.control("release", id).await;
    gate.reached().await;
    // The bounded caller can release its primary owner; the actual worker remains retained.
    operation.release_cleanup_owner();
    let still_owned = !task.is_finished() && fixture.capacity_full();
    let io_owned = fixture.io.available_permits() == 15;
    let no_early_publish =
        stage.directory().exists() && !fixture.root.join("canvases/copy").exists();
    gate.release();
    let result = tokio::time::timeout(Duration::from_secs(4), task)
        .await
        .unwrap()
        .unwrap();
    operation.finish(result.clone());
    let published = fs::read(fixture.root.join("canvases/copy/canvas.json"))
        .is_ok_and(|bytes| bytes == b"accepted host snapshot");
    let next = fixture.operation();
    let freed_exactly_one = fixture.capacity_full();
    next.finish(Ok(json!({})));
    for filler in fillers {
        filler.finish(Ok(json!({})));
    }
    fixture.close().await;
    assert!(
        still_owned,
        "correlation does not release still-running publication"
    );
    assert!(io_owned);
    assert!(no_early_publish);
    assert_eq!(
        result.unwrap(),
        json!({"projectId":"cp_copy", "slug":"copy"})
    );
    assert!(published);
    assert!(!stage.directory().exists());
    assert!(freed_exactly_one);
}

#[tokio::test]
async fn cancellation_during_blocked_publication_fences_the_actual_rename_and_cleans_after_work() {
    let fixture = Arc::new(Fixture::new().await);
    let (stage, operation, id, ticket) = fixture.duplicate();
    let owner = operation.retain_work().unwrap();
    let (mut gate, publication) = Gate::new(operation.clone(), fixture.io.clone());
    let connection = fixture.connection.clone();
    let io = fixture.io.clone();
    let retained_stage = stage.clone();
    let retained_operation = operation.clone();
    let task = tokio::spawn(async move {
        settle_duplicate_call(
            retained_stage,
            ticket,
            connection,
            retained_operation,
            owner,
            io,
            move |stage, value| publication.publish(stage, value),
        )
        .await
    });
    fixture.accepted(id).await;
    fixture.control("release", id).await;
    gate.reached().await;
    operation.cancel();
    operation.finish(Err(errors::timeout()));
    let stage_retained = stage.directory().exists() && !task.is_finished();
    gate.release();
    let result = tokio::time::timeout(Duration::from_secs(4), task)
        .await
        .unwrap()
        .unwrap();
    let cleaned = !stage.directory().exists();
    let destination_absent = !fixture.root.join("canvases/copy").exists();
    let io_released = fixture.io.available_permits() == 16;
    fixture.close().await;
    assert!(
        stage_retained,
        "the worker may still hold staging paths before its guarded effect"
    );
    assert!(result.is_err());
    assert!(cleaned);
    assert!(destination_absent);
    assert!(io_released);
}

#[tokio::test]
async fn destination_collision_preserves_existing_canvas_through_actual_settlement_cleanup() {
    let fixture = Arc::new(Fixture::new().await);
    let (stage, operation, id, ticket) = fixture.duplicate();
    let owner = operation.retain_work().unwrap();
    let (mut gate, publication) = Gate::new(operation.clone(), fixture.io.clone());
    let connection = fixture.connection.clone();
    let io = fixture.io.clone();
    let retained_stage = stage.clone();
    let retained_operation = operation.clone();
    let task = tokio::spawn(async move {
        settle_duplicate_call(
            retained_stage,
            ticket,
            connection,
            retained_operation,
            owner,
            io,
            move |stage, value| publication.publish(stage, value),
        )
        .await
    });
    fixture.accepted(id).await;
    fixture.control("release", id).await;
    gate.reached().await;
    let destination = fixture.root.join("canvases/copy");
    fs::create_dir(&destination).unwrap();
    fs::write(destination.join("canvas.json"), b"existing canvas").unwrap();
    let identity =
        crate::studio::checked_file::Identity::of(&destination.symlink_metadata().unwrap())
            .unwrap();
    gate.release();
    let result = tokio::time::timeout(Duration::from_secs(4), task)
        .await
        .unwrap()
        .unwrap();
    operation.finish(result.clone());
    let preserved = fs::read(destination.join("canvas.json")).unwrap() == b"existing canvas"
        && crate::studio::checked_file::Identity::of(&destination.symlink_metadata().unwrap())
            .unwrap()
            == identity;
    let cleaned = !stage.directory().exists();
    fixture.close().await;
    assert_eq!(result.unwrap_err().code, "name_taken");
    assert!(preserved);
    assert!(cleaned);
}

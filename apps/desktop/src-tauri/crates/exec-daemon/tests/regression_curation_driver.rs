//! Curation-driver regression coverage for idle polling behavior.

mod support;

use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use exec_daemon::capabilities::SessionAuthority;
use exec_daemon::memory::curation_driver::run_curation_driver;
use exec_daemon::memory::judge_exec::JudgeExecutor;
use exec_daemon::memory::writer_exec::WriterExecutor;
use exec_domain::cloud_api::{CloudGateway, Request};
use exec_domain::harness_host::runtime::HarnessHostRuntime;
use exec_domain::reliability::ServiceError;
use exec_domain::store::Store;
use exec_memory_protocol::{MemoryOp, MemoryProtocolError, MemoryResult};

use support::memory_fixture::MemoryTestFixture;

struct CatalogGateway {
    catalog_calls: AtomicUsize,
}

impl CloudGateway for CatalogGateway {
    fn send_bytes<'a>(
        &'a self,
        request: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        if request.segments == ["v1", "inference", "models"] {
            self.catalog_calls.fetch_add(1, Ordering::Relaxed);
        }
        Box::pin(async { Ok(br#"{"models":[],"aliases":{"decide":"test:decide"}}"#.to_vec()) })
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn idle_curation_polls_do_not_fetch_the_model_catalog() {
    let fixture = MemoryTestFixture::setup().await;
    let writer_root = tempfile::tempdir().expect("writer root");
    let runtime = Arc::new(HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().expect("store")),
        writer_root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let writer = Arc::new(WriterExecutor::new(
        runtime,
        SessionAuthority::new(),
        writer_root.path(),
    ));
    let gateway = Arc::new(CatalogGateway {
        catalog_calls: AtomicUsize::new(0),
    });
    let driver = tokio::spawn(run_curation_driver(
        fixture.manager.clone(),
        JudgeExecutor::new(gateway.clone()),
        writer,
    ));

    tokio::time::sleep(Duration::from_millis(150)).await;
    driver.abort();
    let _ = driver.await;
    fixture.shutdown_signal.trigger();

    assert_eq!(
        gateway.catalog_calls.load(Ordering::Relaxed),
        0,
        "an idle curation queue must not refresh the remote model catalog"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn queued_curation_work_fetches_the_model_catalog() {
    let fixture = MemoryTestFixture::setup().await;
    fixture
        .manager
        .query(MemoryOp::ProcessChat {
            trajectory_id: fixture.traj_b_id.clone(),
        })
        .await
        .expect("queue trajectory curation");
    let status = fixture
        .manager
        .query(MemoryOp::GetProcessingStatus { project_id: None })
        .await
        .expect("read queued curation work");
    let MemoryResult::ProcessingStatus(status) = status else {
        panic!("expected processing status");
    };
    assert!(status
        .chats
        .iter()
        .any(|chat| chat.processing.trajectory_id == fixture.traj_b_id));
    let writer_root = tempfile::tempdir().expect("writer root");
    let runtime = Arc::new(HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().expect("store")),
        writer_root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let writer = Arc::new(WriterExecutor::new(
        runtime,
        SessionAuthority::new(),
        writer_root.path(),
    ));
    let gateway = Arc::new(CatalogGateway {
        catalog_calls: AtomicUsize::new(0),
    });
    let driver = tokio::spawn(run_curation_driver(
        fixture.manager.clone(),
        JudgeExecutor::new(gateway.clone()),
        writer,
    ));

    for _ in 0..25 {
        if gateway.catalog_calls.load(Ordering::Relaxed) > 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    driver.abort();
    let _ = driver.await;
    fixture.shutdown_signal.trigger();

    assert!(
        gateway.catalog_calls.load(Ordering::Relaxed) > 0,
        "queued curation work must resolve the current classifier model"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn curation_is_not_hidden_by_more_than_one_hundred_higher_priority_source_jobs() {
    let fixture = MemoryTestFixture::setup().await;
    let trajectory_id = fixture.traj_b_id.clone();
    fixture
        .db
        .with_write(move |conn| {
            for index in 0..101 {
                conn.execute(
                    "INSERT INTO sync_queue (
                        id, work_kind, reason, priority, status, created_at, updated_at
                     ) VALUES (?1, 'reconcile_source', 'test_source', 1000, 'queued', 1, 1)",
                    [format!("source-{index}")],
                )
                .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
            }
            conn.execute(
                "INSERT INTO sync_queue (
                    id, work_kind, subject_id, reason, priority, status, not_before, created_at, updated_at
                 ) VALUES ('curation', 'curate_trajectory', ?1, 'test_curation', 1, 'queued', 0, 1, 1)",
                [trajectory_id],
            )
            .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
            Ok(())
        })
        .await
        .expect("seed lower-priority curation work");
    let writer_root = tempfile::tempdir().expect("writer root");
    let runtime = Arc::new(HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().expect("store")),
        writer_root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let writer = Arc::new(WriterExecutor::new(
        runtime,
        SessionAuthority::new(),
        writer_root.path(),
    ));
    let gateway = Arc::new(CatalogGateway {
        catalog_calls: AtomicUsize::new(0),
    });
    let driver = tokio::spawn(run_curation_driver(
        fixture.manager.clone(),
        JudgeExecutor::new(gateway.clone()),
        writer,
    ));

    for _ in 0..25 {
        if gateway.catalog_calls.load(Ordering::Relaxed) > 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    driver.abort();
    let _ = driver.await;
    fixture.shutdown_signal.trigger();

    assert!(
        gateway.catalog_calls.load(Ordering::Relaxed) > 0,
        "runnable curation work must not be hidden behind the processing list limit"
    );
}

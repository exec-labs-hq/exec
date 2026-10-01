//! A completed paid decision must survive a transient local report failure.

use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use exec_daemon::capabilities::SessionAuthority;
use exec_daemon::memory::client::MemoryManager;
use exec_daemon::memory::curation_driver::run_curation_driver;
use exec_daemon::memory::judge_exec::JudgeExecutor;
use exec_daemon::memory::writer_exec::WriterExecutor;
use exec_domain::cloud_api::{CloudGateway, Request};
use exec_domain::harness_host::runtime::HarnessHostRuntime;
use exec_domain::reliability::ServiceError;
use exec_domain::store::Store;
use exec_memory_protocol::frames::{read_frame, write_frame};
use exec_memory_protocol::{
    CurationStep, JudgeRequest, MemoryOp, MemoryRequest, MemoryResponse, MemoryResult,
    QuestionSpec, Stage,
};
use tokio::net::UnixListener;
use tokio::sync::{mpsc, oneshot};

struct CountingGateway {
    paid_calls: AtomicUsize,
}

struct PendingGateway {
    paid_started: Mutex<Option<oneshot::Sender<()>>>,
}

impl CloudGateway for CountingGateway {
    fn send_bytes<'a>(
        &'a self,
        request: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        let bytes = if request.method.as_str() == "POST" {
            self.paid_calls.fetch_add(1, Ordering::Relaxed);
            br#"{"model":"test:decide","answers":{}}"#.to_vec()
        } else {
            br#"{"aliases":{"decide":"test:decide"}}"#.to_vec()
        };
        Box::pin(async move { Ok(bytes) })
    }
}

impl CloudGateway for PendingGateway {
    fn send_bytes<'a>(
        &'a self,
        request: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        if request.method.as_str() == "POST" {
            let started = self.paid_started.lock().expect("started signal").take();
            started
                .expect("one paid call")
                .send(())
                .expect("driver alive");
            Box::pin(std::future::pending())
        } else {
            Box::pin(async { Ok(br#"{"aliases":{"decide":"test:decide"}}"#.to_vec()) })
        }
    }
}

fn judge_request() -> JudgeRequest {
    JudgeRequest {
        rubric_id: "test".into(),
        rubric_hash: "hash".into(),
        resolved_model: "test:decide".into(),
        cache_key: "cache".into(),
        state: serde_json::json!({ "summary": "redacted" }),
        questions: vec![(
            "outcome".into(),
            QuestionSpec::Choice {
                instructions: "Classify the outcome".into(),
                labels: BTreeMap::from([
                    ("done".into(), Some("Done".into())),
                    ("other".into(), Some("Other".into())),
                ]),
            },
        )],
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn transient_report_disconnect_retries_the_same_result_without_rebuying_decision() {
    let root = tempfile::Builder::new()
        .prefix("memory-report-")
        .tempdir_in("/tmp")
        .expect("short socket path");
    let manager = MemoryManager::new(root.path());
    let listener = UnixListener::bind(manager.query_socket()).expect("query socket");
    let (reports_tx, mut reports_rx) = mpsc::channel(2);
    let server = tokio::spawn(async move {
        let mut issued = false;
        let mut report_count = 0;
        loop {
            let (mut stream, _) = listener.accept().await.expect("accept");
            let request: MemoryRequest =
                serde_json::from_slice(&read_frame(&mut stream).await.expect("request frame"))
                    .expect("request JSON");
            let result = match request.op {
                MemoryOp::HasCurationWork => MemoryResult::CurationWorkAvailable(!issued),
                MemoryOp::CurationNext { .. } => {
                    issued = true;
                    MemoryResult::CurationStep(CurationStep::Judge {
                        job_id: "job".into(),
                        stage: Stage::L1,
                        report_token: "lease-token".into(),
                        request: judge_request(),
                    })
                }
                op @ MemoryOp::CurationReport { .. } => {
                    reports_tx
                        .send(serde_json::to_value(op).expect("report JSON"))
                        .await
                        .expect("capture report");
                    report_count += 1;
                    if report_count == 1 {
                        // The first report reached memoryd, but its local reply was lost.
                        continue;
                    }
                    MemoryResult::Ack
                }
                MemoryOp::CurationHeartbeat { .. } => MemoryResult::Ack,
                other => panic!("unexpected operation: {other:?}"),
            };
            let response = MemoryResponse {
                request_id: request.request_id,
                result: Ok(result),
            };
            write_frame(
                &mut stream,
                &serde_json::to_vec(&response).expect("response JSON"),
            )
            .await
            .expect("reply");
        }
    });

    let runtime = Arc::new(HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().expect("store")),
        root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let writer = Arc::new(WriterExecutor::new(
        runtime,
        SessionAuthority::new(),
        root.path(),
    ));
    let gateway = Arc::new(CountingGateway {
        paid_calls: AtomicUsize::new(0),
    });
    let driver = tokio::spawn(run_curation_driver(
        manager,
        JudgeExecutor::new(gateway.clone()),
        writer,
    ));

    let first = tokio::time::timeout(Duration::from_secs(2), reports_rx.recv())
        .await
        .expect("first report")
        .expect("report payload");
    let second = tokio::time::timeout(Duration::from_secs(2), reports_rx.recv()).await;
    driver.abort();
    server.abort();

    assert_eq!(second.expect("report must be retried"), Some(first));
    assert_eq!(gateway.paid_calls.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn cancelling_driver_does_not_leave_an_orphaned_lease_heartbeat() {
    let root = tempfile::Builder::new()
        .prefix("memory-heartbeat-")
        .tempdir_in("/tmp")
        .expect("short socket path");
    let manager = MemoryManager::new(root.path());
    let listener = UnixListener::bind(manager.query_socket()).expect("query socket");
    let server = tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.expect("accept");
            let request: MemoryRequest =
                serde_json::from_slice(&read_frame(&mut stream).await.expect("request frame"))
                    .expect("request JSON");
            let result = match request.op {
                MemoryOp::HasCurationWork => MemoryResult::CurationWorkAvailable(true),
                MemoryOp::CurationNext { .. } => MemoryResult::CurationStep(CurationStep::Judge {
                    job_id: "job".into(),
                    stage: Stage::L1,
                    report_token: "lease-token".into(),
                    request: judge_request(),
                }),
                MemoryOp::CurationHeartbeat { .. } => MemoryResult::Ack,
                other => panic!("unexpected operation: {other:?}"),
            };
            write_frame(
                &mut stream,
                &serde_json::to_vec(&MemoryResponse {
                    request_id: request.request_id,
                    result: Ok(result),
                })
                .expect("response JSON"),
            )
            .await
            .expect("reply");
        }
    });
    let runtime = Arc::new(HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().expect("store")),
        root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let writer = Arc::new(WriterExecutor::new(
        runtime,
        SessionAuthority::new(),
        root.path(),
    ));
    let baseline_tasks = tokio::runtime::Handle::current()
        .metrics()
        .num_alive_tasks();
    let (paid_started_tx, paid_started_rx) = oneshot::channel();
    let driver = tokio::spawn(run_curation_driver(
        manager,
        JudgeExecutor::new(Arc::new(PendingGateway {
            paid_started: Mutex::new(Some(paid_started_tx)),
        })),
        writer,
    ));
    tokio::time::timeout(Duration::from_secs(2), paid_started_rx)
        .await
        .expect("paid call started")
        .expect("signal sender alive");

    driver.abort();
    assert!(driver.await.expect_err("cancelled driver").is_cancelled());
    tokio::task::yield_now().await;
    let remaining_tasks = tokio::runtime::Handle::current()
        .metrics()
        .num_alive_tasks();
    server.abort();

    assert_eq!(
        remaining_tasks, baseline_tasks,
        "the cancelled driver left a live heartbeat"
    );
}

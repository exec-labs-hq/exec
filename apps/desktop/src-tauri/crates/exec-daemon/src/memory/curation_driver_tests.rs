use std::{collections::BTreeMap, future::Future, pin::Pin};

use exec_domain::cloud_api::{CloudGateway, Request};
use exec_domain::harness_host::runtime::HarnessHostRuntime;
use exec_domain::reliability::ServiceError;
use exec_domain::store::Store;
use exec_memory_protocol::frames::{read_frame, write_frame};
use exec_memory_protocol::{
    JudgeRequest, MemoryRequest, MemoryResponse, QuestionSpec, WriterRequest,
};
use tokio::{net::UnixListener, sync::mpsc};

use super::*;
use crate::capabilities::SessionAuthority;

struct NoopGateway;
impl CloudGateway for NoopGateway {
    fn send_bytes<'a>(
        &'a self,
        _: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        Box::pin(async { Ok(br#"{"aliases":{"decide":"test:decide"}}"#.to_vec()) })
    }
}

fn leased_step(check_write: bool) -> CurationStep {
    if check_write {
        let req = WriterRequest {
            job_id: "job-w".into(),
            story: serde_json::json!({}),
            similar: vec![],
            route: vec![],
        };
        return CurationStep::Write {
            job_id: "job-w".into(),
            report_token: "tok-w".into(),
            request: req,
        };
    }
    let q = QuestionSpec::Choice {
        instructions: "i".into(),
        labels: BTreeMap::new(),
    };
    let req = JudgeRequest {
        rubric_id: "r".into(),
        rubric_hash: "h".into(),
        resolved_model: "test:decide".into(),
        cache_key: "k".into(),
        state: serde_json::json!({}),
        questions: vec![("q".into(), q)],
    };
    CurationStep::Judge {
        job_id: "job-j".into(),
        stage: Stage::L1,
        report_token: "tok-j".into(),
        request: req,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn gate_disabling_after_lease_parks_judge_and_write_steps_via_report() {
    for check_write in [false, true] {
        let root = tempfile::Builder::new()
            .prefix("cur-")
            .tempdir_in("/tmp")
            .unwrap();
        let manager = MemoryManager::new(root.path());
        let listener = UnixListener::bind(manager.query_socket()).unwrap();
        let gate = OssMemoryGate::new(true, true);
        let server_gate = gate.clone();
        let (tx, mut rx) = mpsc::channel(1);
        let server = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let req: MemoryRequest =
                    serde_json::from_slice(&read_frame(&mut stream).await.unwrap()).unwrap();
                let result = match req.op {
                    MemoryOp::HasCurationWork => MemoryResult::CurationWorkAvailable(true),
                    MemoryOp::CurationNext { .. } => {
                        server_gate.set_openrouter_configured(false);
                        MemoryResult::CurationStep(leased_step(check_write))
                    }
                    op @ MemoryOp::CurationReport { .. } => {
                        let _ = tx.send(op).await;
                        MemoryResult::Ack
                    }
                    other => panic!("unexpected op: {other:?}"),
                };
                let resp = MemoryResponse {
                    request_id: req.request_id,
                    result: Ok(result),
                };
                write_frame(&mut stream, &serde_json::to_vec(&resp).unwrap())
                    .await
                    .unwrap();
            }
        });
        let store = Arc::new(Store::open_in_memory().unwrap());
        let rt = Arc::new(HarnessHostRuntime::new(
            store,
            root.path().join("a"),
            None,
            "t".into(),
        ));
        let writer = Arc::new(WriterExecutor::new(
            rt,
            SessionAuthority::new(),
            root.path(),
        ));
        let judge = JudgeExecutor::new(Arc::new(NoopGateway));
        let driver = tokio::spawn(run_curation_driver_gated(manager, judge, writer, gate));
        let reported = tokio::time::timeout(Duration::from_secs(2), rx.recv())
            .await
            .expect("leased job must be reported promptly")
            .expect("report received");
        driver.abort();
        server.abort();
        let expected = if check_write {
            MemoryOp::CurationReport {
                job_id: "job-w".into(),
                stage: Stage::L4,
                report_token: "tok-w".into(),
                result: StageResult::Write(Err(WriterError::Unavailable(
                    WriterUnavailable::default(),
                ))),
            }
        } else {
            MemoryOp::CurationReport {
                job_id: "job-j".into(),
                stage: Stage::L1,
                report_token: "tok-j".into(),
                result: StageResult::Judge(Err(JudgeError::Unavailable)),
            }
        };
        assert_eq!(reported, expected);
    }
}

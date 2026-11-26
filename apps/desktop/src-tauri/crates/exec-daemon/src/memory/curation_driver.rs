//! Thin daemon-side executor for curation steps requested by memoryd.

use std::sync::Arc;
use std::time::Duration;

use exec_memory_protocol::{CurationStep, MemoryOp, MemoryResult, StageResult};

use super::client::MemoryManager;
use super::judge_exec::JudgeExecutor;
use super::writer_exec::WriterExecutor;

const IDLE_FLOOR: Duration = Duration::from_millis(250);
const UNAVAILABLE_DELAY: Duration = Duration::from_secs(5);
const HEARTBEAT_EVERY: Duration = Duration::from_secs(20);
const REPORT_RETRY_DELAYS: [Duration; 2] = [Duration::from_millis(250), Duration::from_secs(1)];

pub async fn run_curation_driver(
    manager: MemoryManager,
    judge: Arc<JudgeExecutor>,
    writer: Arc<WriterExecutor>,
) {
    loop {
        let has_curation_work = match manager.query(MemoryOp::HasCurationWork).await {
            Ok(MemoryResult::CurationWorkAvailable(available)) => available,
            _ => {
                tokio::time::sleep(UNAVAILABLE_DELAY).await;
                continue;
            }
        };
        if !has_curation_work {
            tokio::time::sleep(Duration::from_secs(2)).await;
            continue;
        }
        let judge_model = judge.resolved_model().await.ok();
        let step = manager.query(MemoryOp::CurationNext { judge_model }).await;
        match step {
            Ok(MemoryResult::CurationStep(CurationStep::Judge {
                job_id,
                stage,
                report_token,
                request,
            })) => {
                let heartbeat = start_heartbeat(manager.clone(), job_id.clone());
                let result = judge.run(request).await;
                report_step(
                    &manager,
                    MemoryOp::CurationReport {
                        job_id,
                        stage,
                        report_token,
                        result: StageResult::Judge(result),
                    },
                )
                .await;
                drop(heartbeat);
            }
            Ok(MemoryResult::CurationStep(CurationStep::Write {
                job_id,
                report_token,
                request,
            })) => {
                let heartbeat = start_heartbeat(manager.clone(), job_id.clone());
                let result = writer.run(request).await;
                report_step(
                    &manager,
                    MemoryOp::CurationReport {
                        job_id,
                        stage: exec_memory_protocol::Stage::L4,
                        report_token,
                        result: StageResult::Write(result),
                    },
                )
                .await;
                drop(heartbeat);
            }
            Ok(MemoryResult::CurationStep(CurationStep::Idle { retry_in_ms })) => {
                tokio::time::sleep(IDLE_FLOOR.max(Duration::from_millis(retry_in_ms))).await;
            }
            _ => tokio::time::sleep(UNAVAILABLE_DELAY).await,
        }
    }
}

async fn report_step(manager: &MemoryManager, report: MemoryOp) {
    let mut retry_delays = REPORT_RETRY_DELAYS.into_iter();
    loop {
        match manager.query(report.clone()).await {
            Ok(MemoryResult::Ack) => return,
            Err(error) => {
                if matches!(error.code.as_str(), "unavailable" | "timeout") {
                    if let Some(delay) = retry_delays.next() {
                        tokio::time::sleep(delay).await;
                        continue;
                    }
                }
                tracing::warn!(target: "execd", code = %error.code, "curation report was not confirmed");
                return;
            }
            Ok(_) => {
                tracing::warn!(target: "execd", "Curation report returned an unexpected response");
                return;
            }
        }
    }
}

struct HeartbeatGuard(tokio::task::JoinHandle<()>);

impl Drop for HeartbeatGuard {
    fn drop(&mut self) {
        self.0.abort();
    }
}

fn start_heartbeat(manager: MemoryManager, job_id: String) -> HeartbeatGuard {
    HeartbeatGuard(tokio::spawn(async move {
        loop {
            tokio::time::sleep(HEARTBEAT_EVERY).await;
            let _ = manager
                .query(MemoryOp::CurationHeartbeat {
                    job_id: job_id.clone(),
                })
                .await;
        }
    }))
}

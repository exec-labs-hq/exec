//! Deliberately opt-in live evaluator for memory classifier thresholds.
//!
//! Usage: securely set `EXEC_MEMORY_GOLDEN_BEARER` in the environment, then run
//! `cargo run -p exec-daemon --bin exec-memory-golden -- --live`.
//! It has no default action and is never called from a test, build script,
//! or production daemon loop.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use exec_daemon::memory::golden::{run, GoldenReport, GoldenSet};
use exec_daemon::memory::judge_exec::JudgeExecutor;
use exec_domain::cloud_api::{send_authorized, CloudApiClient, CloudGateway, Request};
use exec_domain::reliability::ServiceError;

struct ExplicitBearerGateway {
    client: CloudApiClient,
    bearer: String,
}

#[derive(Clone, Copy)]
enum RunMode {
    QualityGate,
    ReportOnly,
}

impl CloudGateway for ExplicitBearerGateway {
    fn send_bytes<'a>(
        &'a self,
        request: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        Box::pin(async move { send_authorized(&self.client, &self.bearer, request).await })
    }
}

#[tokio::main]
async fn main() {
    let mode = match std::env::args().skip(1).collect::<Vec<_>>().as_slice() {
        [live] if live == "--live" => RunMode::QualityGate,
        [live, report_only] if live == "--live" && report_only == "--report-only" => {
            RunMode::ReportOnly
        }
        _ => {
            eprintln!(
                "Usage: EXEC_MEMORY_GOLDEN_BEARER=... exec-memory-golden --live [--report-only]"
            );
            std::process::exit(2);
        }
    };
    let bearer = match std::env::var("EXEC_MEMORY_GOLDEN_BEARER") {
        Ok(value) if !value.trim().is_empty() => value,
        _ => {
            eprintln!("Set EXEC_MEMORY_GOLDEN_BEARER before running the live evaluator.");
            std::process::exit(2);
        }
    };
    let client = match CloudApiClient::from_environment() {
        Ok(client) => client,
        Err(error) => {
            eprintln!("Cannot configure the gateway: {error}");
            std::process::exit(2);
        }
    };
    let set = match GoldenSet::embedded() {
        Ok(set) => set,
        Err(error) => {
            eprintln!("Cannot load golden pairs: {error}");
            std::process::exit(2);
        }
    };
    let gateway = Arc::new(ExplicitBearerGateway { client, bearer });
    let report = run(&JudgeExecutor::new(gateway), &set).await;
    match serde_json::to_string_pretty(&report) {
        Ok(json) => println!("{json}"),
        Err(_) => {
            eprintln!("Cannot render golden report.");
            std::process::exit(1);
        }
    }
    if should_fail(mode, &report) {
        std::process::exit(1);
    }
}

fn should_fail(mode: RunMode, report: &GoldenReport) -> bool {
    report.completed_pairs != report.pairs
        || !report.failed_pairs.is_empty()
        || (matches!(mode, RunMode::QualityGate) && !report.quality.passed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use exec_daemon::memory::golden_metrics::QualityAcceptance;

    fn completed_report(quality_passed: bool) -> GoldenReport {
        GoldenReport {
            pairs: 30,
            completed_pairs: 30,
            quality: QualityAcceptance {
                policy: "test".into(),
                passed: quality_passed,
                failures: Vec::new(),
            },
            ..Default::default()
        }
    }

    #[test]
    fn quality_gate_rejects_completed_low_quality_report() {
        assert!(should_fail(RunMode::QualityGate, &completed_report(false)));
    }

    #[test]
    fn report_only_keeps_low_quality_report_manual() {
        assert!(!should_fail(RunMode::ReportOnly, &completed_report(false)));
    }

    #[test]
    fn report_only_rejects_incomplete_run() {
        let mut report = completed_report(true);
        report.completed_pairs -= 1;

        assert!(should_fail(RunMode::ReportOnly, &report));
    }
}

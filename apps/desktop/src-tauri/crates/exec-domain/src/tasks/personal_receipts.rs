//! Native read composition for personal result receipts.
use super::TaskService;
use crate::store::orchestration::{
    PersonalReceiptStatus, PersonalReportSource, PersonalResult, PersonalWorkerReceipt, RunView,
};
use crate::store::Store;
use std::path::{Component, Path};
use std::time::{Duration, Instant};

const READ_BUDGET: Duration = Duration::from_secs(3);

#[cfg(test)]
#[path = "personal_wait_tests.rs"]
mod personal_wait_tests;

impl TaskService {
    pub fn read_orchestration(
        &self,
        store: &Store,
        user: &str,
        thread: &str,
        now_ms: i64,
    ) -> Result<Option<RunView>, String> {
        let mut run = store.thread_orchestration(user, thread, now_ms)?;
        if let Some(run) = &mut run {
            self.enrich_personal_receipts(store, user, run, now_ms, Instant::now())?;
        }
        Ok(run)
    }

    pub fn read_active_orchestrations(
        &self,
        store: &Store,
        user: &str,
        now_ms: i64,
    ) -> Result<Vec<RunView>, String> {
        let mut runs = store.active_orchestrations(user, now_ms)?;
        let started = Instant::now();
        for run in &mut runs {
            self.enrich_personal_receipts(store, user, run, now_ms, started)?;
        }
        Ok(runs)
    }

    fn enrich_personal_receipts(
        &self,
        store: &Store,
        user: &str,
        run: &mut RunView,
        now_ms: i64,
        started: Instant,
    ) -> Result<(), String> {
        let Some(inputs) = store.personal_receipt_inputs(user, &run.thread_id, &run.run_id)? else {
            return Ok(());
        };
        let folder = self.resolve_execution_directory(&inputs.thread).ok();
        let waits = store.personal_queue_waits(user, &run.run_id, now_ms, &run.workers)?;
        for worker in &mut run.workers {
            worker.waiting_on = waits.get(&worker.id).cloned();
            let Some(result) = inputs
                .results
                .get(&worker.id)
                .filter(|result| result.generation == worker.generation)
            else {
                continue;
            };
            let receipt = receipt(result, folder.as_deref(), started);
            worker.latest_report_source = receipt.source.map(|source| {
                match source {
                    PersonalReportSource::Explicit => "explicit",
                    PersonalReportSource::Fallback => "fallback",
                }
                .to_string()
            });
            worker.latest_report_revision = receipt.report_revision;
            worker.personal_receipt = Some(receipt);
        }
        Ok(())
    }
}

fn receipt(
    result: &PersonalResult,
    folder: Option<&Path>,
    started: Instant,
) -> PersonalWorkerReceipt {
    let mut receipt = PersonalWorkerReceipt {
        generation: result.generation,
        report_revision: result.revision,
        source: None,
        status: PersonalReceiptStatus::Checking,
        declared_artifacts: 0,
        resolved_artifacts: 0,
    };
    match result.source.as_deref() {
        Some("fallback") => {
            receipt.source = Some(PersonalReportSource::Fallback);
            receipt.status = PersonalReceiptStatus::FinishedWithoutReport;
        }
        Some("reported") => {
            receipt.source = Some(PersonalReportSource::Explicit);
            let artifacts = result
                .artifacts
                .as_deref()
                .and_then(|raw| serde_json::from_str::<Vec<String>>(raw).ok());
            let Some(artifacts) = artifacts
                .filter(|paths| paths.len() <= crate::orchestration::outgoing::ARTIFACTS_MAX)
            else {
                receipt.status = PersonalReceiptStatus::PartlyFinished;
                return receipt;
            };
            receipt.declared_artifacts = artifacts.len();
            if started.elapsed() >= READ_BUDGET {
                return receipt;
            }
            for path in &artifacts {
                if started.elapsed() >= READ_BUDGET {
                    return receipt;
                }
                if folder.is_some_and(|folder| resolves_file(folder, path)) {
                    receipt.resolved_artifacts += 1;
                }
            }
            receipt.status = if result.outcome.as_deref() == Some("ok")
                && folder.is_some()
                && receipt.declared_artifacts == receipt.resolved_artifacts
            {
                PersonalReceiptStatus::Ready
            } else {
                PersonalReceiptStatus::PartlyFinished
            };
        }
        _ => {}
    }
    receipt
}

fn resolves_file(folder: &Path, reference: &str) -> bool {
    let reference = reference.strip_prefix("./").unwrap_or(reference);
    if reference.is_empty()
        || reference.contains('\\')
        || reference.chars().any(char::is_control)
        || reference.chars().count() > crate::orchestration::outgoing::ARTIFACT_MAX_CHARS
    {
        return false;
    }
    let relative = Path::new(reference);
    if relative
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return false;
    }
    let mut path = folder.to_path_buf();
    for component in relative.components() {
        path.push(component);
        if path
            .symlink_metadata()
            .map_or(true, |metadata| metadata.file_type().is_symlink())
        {
            return false;
        }
    }
    crate::fs::workspace_file_link_entry(folder, reference)
        .ok()
        .flatten()
        .is_some()
        && crate::fs::relative_file_is_readable(folder, relative)
}

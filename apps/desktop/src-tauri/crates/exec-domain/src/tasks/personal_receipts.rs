//! Native read composition for personal result receipts.
use super::personal_resources::{
    self as resources, PersonalResourceCandidate, PersonalResourceLookup, PersonalResourceTarget,
};
use super::TaskService;
use crate::store::orchestration::{
    PersonalReceiptStatus, PersonalReportSource, PersonalResult, PersonalWorkerReceipt, RunView,
};
use crate::store::Store;
use std::path::Path;
use std::time::{Duration, Instant};

const READ_BUDGET: Duration = Duration::from_secs(3);
/// Eight declared results plus at most eight Artifacts and eight Canvases.
const MAX_RESOURCES: usize = 24;
/// Eight saved and eight draft Artifacts, and eight saved and eight draft Canvases, per Task.
const MAX_INVENTORY: usize = 32;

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
        let manifests = folder.as_deref().map_or_else(Vec::new, |folder| {
            resources::discovered(folder, started, READ_BUDGET)
        });
        run.personal_resources = manifests
            .iter()
            .take(MAX_INVENTORY)
            .map(|candidate| candidate.descriptor.clone())
            .collect();
        for worker in &mut run.workers {
            worker.waiting_on = waits.get(&worker.id).cloned();
            let Some(result) = inputs
                .results
                .get(&worker.id)
                .filter(|result| result.generation == worker.generation)
            else {
                continue;
            };
            let (mut receipt, files) =
                receipt(result, &inputs.thread.id, folder.as_deref(), started);
            for candidate in attributed(&files, &manifests) {
                add_resource(&mut receipt, candidate);
            }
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

    /// Authoritative lookup for a later Open. The descriptor id is honored only for the exact
    /// owned chat, the worker's current generation and the same report revision; a renderer
    /// path is never an input. Returns the locator inside the chat's registered folder.
    pub fn resolve_personal_resource(
        &self,
        store: &Store,
        user: &str,
        thread: &str,
        run_id: &str,
        lookup: &PersonalResourceLookup<'_>,
    ) -> Result<Option<PersonalResourceCandidate>, String> {
        let PersonalResourceLookup {
            worker_id,
            generation,
            report_revision,
            resource_id,
        } = *lookup;
        let Some(inputs) = store.personal_receipt_inputs(user, thread, run_id)? else {
            return Ok(None);
        };
        let Some(result) = inputs.results.get(worker_id).filter(|result| {
            result.generation == generation
                && result.revision == Some(report_revision)
                && result.source.is_some()
        }) else {
            return Ok(None);
        };
        let Ok(folder) = self.resolve_execution_directory(&inputs.thread) else {
            return Ok(None);
        };
        let started = Instant::now();
        let (_, files) = receipt(result, &inputs.thread.id, Some(&folder), started);
        let manifests = resources::discovered(&folder, started, READ_BUDGET);
        let linked: Vec<_> = attributed(&files, &manifests).cloned().collect();
        Ok(files
            .into_iter()
            .chain(linked)
            .find(|candidate| candidate.descriptor.resource_id == resource_id))
    }

    /// Authoritative lookup for a Task-level manifest resource: the exact owned chat and a native
    /// rediscovery under its folder, independent of any worker report. Declared files are not
    /// part of this inventory.
    pub fn resolve_personal_task_resource(
        &self,
        store: &Store,
        user: &str,
        thread: &str,
        run_id: &str,
        resource_id: &str,
    ) -> Result<Option<PersonalResourceCandidate>, String> {
        let Some(inputs) = store.personal_receipt_inputs(user, thread, run_id)? else {
            return Ok(None);
        };
        let Ok(folder) = self.resolve_execution_directory(&inputs.thread) else {
            return Ok(None);
        };
        Ok(resources::discovered(&folder, Instant::now(), READ_BUDGET)
            .into_iter()
            .take(MAX_INVENTORY)
            .find(|candidate| candidate.descriptor.resource_id == resource_id))
    }
}

/// Manifest resources a worker's own resolved declared file points into. Nothing else is tied to
/// a worker: the rest of the Task inventory has no proven worker association.
fn attributed<'a>(
    files: &'a [PersonalResourceCandidate],
    manifests: &'a [PersonalResourceCandidate],
) -> impl Iterator<Item = &'a PersonalResourceCandidate> {
    manifests.iter().filter(move |manifest| {
        manifest.target.owned_directory().is_some_and(|directory| {
            files.iter().any(|file| {
                matches!(&file.target, PersonalResourceTarget::File { relative }
                    if relative.starts_with(&directory))
            })
        })
    })
}

fn add_resource(receipt: &mut PersonalWorkerReceipt, candidate: &PersonalResourceCandidate) {
    if receipt.resources.len() < MAX_RESOURCES
        && !receipt
            .resources
            .iter()
            .any(|known| known.resource_id == candidate.descriptor.resource_id)
    {
        receipt.resources.push(candidate.descriptor.clone());
    }
}

/// Declared results resolve for any report source so partial outputs of fallback and failed
/// reports stay available; only an explicit, fully resolved, successful report is Ready.
fn receipt(
    result: &PersonalResult,
    thread_id: &str,
    folder: Option<&Path>,
    started: Instant,
) -> (PersonalWorkerReceipt, Vec<PersonalResourceCandidate>) {
    let mut receipt = PersonalWorkerReceipt {
        generation: result.generation,
        report_revision: result.revision,
        source: None,
        status: PersonalReceiptStatus::Checking,
        declared_artifacts: 0,
        resolved_artifacts: 0,
        resources: Vec::new(),
        missing_artifacts: Vec::new(),
    };
    let explicit = match result.source.as_deref() {
        Some("fallback") => {
            receipt.source = Some(PersonalReportSource::Fallback);
            receipt.status = PersonalReceiptStatus::FinishedWithoutReport;
            false
        }
        Some("reported") => {
            receipt.source = Some(PersonalReportSource::Explicit);
            true
        }
        _ => return (receipt, Vec::new()),
    };
    let declared = result
        .artifacts
        .as_deref()
        .and_then(|raw| serde_json::from_str::<Vec<String>>(raw).ok())
        .filter(|paths| paths.len() <= crate::orchestration::outgoing::ARTIFACTS_MAX);
    let Some(declared) = declared else {
        if explicit {
            receipt.status = PersonalReceiptStatus::PartlyFinished;
        }
        return (receipt, Vec::new());
    };
    receipt.declared_artifacts = declared.len();
    let scan = resources::declared_files(folder, thread_id, &declared, started, READ_BUDGET);
    receipt.resolved_artifacts = scan.resolved;
    receipt.missing_artifacts = scan.missing;
    for candidate in &scan.candidates {
        add_resource(&mut receipt, candidate);
    }
    if explicit && !scan.out_of_time {
        receipt.status = if result.outcome.as_deref() == Some("ok")
            && folder.is_some()
            && receipt.declared_artifacts == receipt.resolved_artifacts
        {
            PersonalReceiptStatus::Ready
        } else {
            PersonalReceiptStatus::PartlyFinished
        };
    }
    (receipt, scan.candidates)
}

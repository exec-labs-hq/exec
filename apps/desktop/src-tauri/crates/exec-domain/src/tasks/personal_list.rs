//! The paged resource list: manifests, worker-declared files, then ordinary Task files.
use super::personal_open::READ_BUDGET;
use super::personal_open_types::{ClaimView, PersonalResourceItem, PersonalResourceList};
use super::personal_open_view::{candidate_item, item};
use super::personal_resources as resources;
use super::TaskService;
use crate::reliability::ServiceError;
use crate::store::orchestration::PersonalResourceKind;
use crate::store::Store;
use std::time::Instant;

/// The largest page. Manifests fill the first page before any file.
pub const MAX_PAGE: usize = 64;

impl TaskService {
    /// The owned chat's resources, one bounded page at a time. Works with Swarm OFF and no Run.
    /// `cursor` is an opaque value from `next_cursor`. Order is stable between calls, so a page
    /// never repeats or skips an item unless files change meanwhile.
    pub fn list_personal_resources(
        &self,
        store: &Store,
        user: &str,
        thread: &str,
        now_ms: i64,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<PersonalResourceList, ServiceError> {
        let scope = self.personal_scope(store, user, thread)?;
        let start = match cursor {
            None => 0,
            Some(raw) => raw
                .strip_prefix('p')
                .and_then(|digits| digits.parse::<usize>().ok())
                .ok_or_else(|| {
                    ServiceError::new("invalid_input", "That page is not available.", false)
                })?,
        };
        let limit = limit.clamp(1, MAX_PAGE);
        let started = Instant::now();
        let mut items: Vec<PersonalResourceItem> = Vec::new();
        let mut push = |entry: PersonalResourceItem| {
            if !items
                .iter()
                .any(|known| known.resource_id == entry.resource_id)
            {
                items.push(entry);
            }
        };
        for candidate in resources::discovered(&scope.folder, started, READ_BUDGET) {
            push(candidate_item(&candidate, None));
        }
        let run = self
            .read_orchestration(store, user, thread, now_ms)
            .map_err(|_| ServiceError::internal())?;
        for worker in run.iter().flat_map(|run| run.workers.iter()) {
            let Some(receipt) = &worker.personal_receipt else {
                continue;
            };
            let Some(revision) = receipt.report_revision else {
                continue;
            };
            for descriptor in receipt.resources.iter().filter(|descriptor| {
                matches!(
                    descriptor.kind,
                    PersonalResourceKind::File | PersonalResourceKind::Document
                )
            }) {
                push(item(
                    descriptor,
                    Some(ClaimView {
                        worker_id: worker.id.clone(),
                        generation: receipt.generation,
                        report_revision: revision,
                    }),
                ));
            }
        }
        let (files, truncated) = resources::task_files(&scope.folder, thread, READ_BUDGET);
        for candidate in files {
            push(candidate_item(&candidate, None));
        }
        let end = (start + limit).min(items.len());
        let next_cursor = (end < items.len()).then(|| format!("p{end}"));
        let resources = items
            .into_iter()
            .skip(start)
            .take(end.saturating_sub(start))
            .collect();
        Ok(PersonalResourceList {
            thread_id: thread.to_string(),
            access: scope.access,
            truncated,
            next_cursor,
            resources,
        })
    }
}

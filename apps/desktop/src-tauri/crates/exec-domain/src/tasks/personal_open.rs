//! List, open and save for a personal chat's resources. Every call re-derives the target under the
//! owned Task folder from opaque ids: a renderer path, root or label is never an input, and a
//! missing, moved, linked or stale target is `not_found`.
use super::personal_open_types::{
    PersonalAccess, PersonalAdmission, PersonalClaim, PersonalResourceOpened, PersonalResourceSaved,
};
use super::personal_open_view::{candidate_item, claim_view, file_admission};
use super::personal_resources::{
    self as resources, PersonalResourceCandidate, PersonalResourceLookup, PersonalResourceTarget,
};
use super::personal_save;
use super::TaskService;
use crate::fs::pin_regular_file;
use crate::reliability::ServiceError;
use crate::store::tasks::PersonalScopeAccess;
use crate::store::Store;
use std::path::PathBuf;
use std::time::Duration;

pub(super) const READ_BUDGET: Duration = Duration::from_secs(3);
pub(super) fn not_found() -> ServiceError {
    ServiceError::new("not_found", "This result is no longer available.", false)
}

pub(super) fn read_only() -> ServiceError {
    ServiceError::new(
        "read_only",
        "This chat is archived. Restore it to make changes.",
        false,
    )
}

fn internal(_: String) -> ServiceError {
    ServiceError::internal()
}

pub(super) struct Scope {
    pub(super) folder: PathBuf,
    pub(super) access: PersonalAccess,
}

/// The version the person opened. Both values should be sent; the hash catches a same-millisecond,
/// same-length external edit.
pub struct SaveExpectation<'a> {
    pub modified_at: u64,
    pub sha256: &'a str,
}

/// The file a document capability may pin: its path and the inode, size and time that were checked.
pub struct PersonalDocumentGrant {
    pub path: PathBuf,
    pub device: u64,
    pub inode: u64,
    pub size: u64,
    pub modified_ns: u128,
}

/// One caller's exact claim on a resource: ids only.
pub struct Target<'a> {
    pub user: &'a str,
    pub thread: &'a str,
    pub resource_id: &'a str,
    pub claim: Option<&'a PersonalClaim>,
    pub now_ms: i64,
}

impl TaskService {
    pub(super) fn personal_scope(
        &self,
        store: &Store,
        user: &str,
        thread: &str,
    ) -> Result<Scope, ServiceError> {
        if thread.is_empty() || thread.len() > 128 {
            return Err(not_found());
        }
        let scope = store
            .personal_task_scope(user, thread)
            .map_err(internal)?
            .ok_or_else(not_found)?;
        let folder = self
            .resolve_execution_directory(&scope.thread)
            .map_err(|_| not_found())?;
        let access = match scope.access {
            PersonalScopeAccess::Edit => PersonalAccess::Edit,
            PersonalScopeAccess::ReadOnly => PersonalAccess::ReadOnly,
        };
        Ok(Scope { folder, access })
    }

    pub fn open_personal_resource(
        &self,
        store: &Store,
        target: &Target<'_>,
    ) -> Result<PersonalResourceOpened, ServiceError> {
        let scope = self.personal_scope(store, target.user, target.thread)?;
        let candidate = self.candidate(store, target, &scope)?;
        let admission = match &candidate.target {
            PersonalResourceTarget::Artifact { slug, draft } => PersonalAdmission::Artifact {
                artifact_id: candidate.descriptor.resource_id.clone(),
                slug: slug.clone(),
                draft: *draft,
                version_id: None,
            },
            PersonalResourceTarget::Canvas { slug, draft }
            | PersonalResourceTarget::Editor { slug, draft, .. } => PersonalAdmission::Canvas {
                project_id: candidate.descriptor.resource_id.clone(),
                slug: slug.clone(),
                draft: *draft,
                surface: candidate.target.surface(),
            },
            PersonalResourceTarget::File { relative } => file_admission(&scope, relative)?,
        };
        Ok(PersonalResourceOpened {
            thread_id: target.thread.to_string(),
            access: scope.access,
            item: candidate_item(&candidate, target.claim.map(claim_view)),
            admission,
        })
    }

    /// Saves one file or document the person edits. The write needs the same exact claim as Open
    /// (when the file came from a worker report), a chat that is not archived, and the exact
    /// version that was opened. `before_write` runs under the file's save slot, right before the
    /// replacing rename, so scope, archive state and the account are checked at the effect.
    pub fn save_personal_resource(
        &self,
        store: &Store,
        target: &Target<'_>,
        content: &str,
        expected: SaveExpectation<'_>,
        before_write: &dyn Fn() -> Result<(), ServiceError>,
    ) -> Result<PersonalResourceSaved, ServiceError> {
        let scope = self.personal_scope(store, target.user, target.thread)?;
        let candidate = self.candidate(store, target, &scope)?;
        let PersonalResourceTarget::File { relative } = &candidate.target else {
            return Err(ServiceError::new(
                "invalid_input",
                "This result cannot be edited here.",
                false,
            ));
        };
        if scope.access != PersonalAccess::Edit {
            return Err(read_only());
        }
        let recheck = || {
            let again = self.personal_scope(store, target.user, target.thread)?;
            if again.access != PersonalAccess::Edit || again.folder != scope.folder {
                return Err(read_only());
            }
            before_write()
        };
        let saved = personal_save::save(
            &scope.folder,
            relative,
            content,
            &personal_save::Expected {
                modified_at: expected.modified_at,
                sha256: expected.sha256,
            },
            &recheck,
        )?;
        Ok(PersonalResourceSaved {
            resource_id: candidate.descriptor.resource_id,
            version: resources::file_version(&scope.folder, relative),
            modified_at: saved.metadata.modified_at,
            size: saved.metadata.size,
            sha256: saved.sha256.unwrap_or_default(),
        })
    }

    /// The exact file a native document capability may be minted for, with the identity of the
    /// descriptor the checks ran on. It only travels between native layers and never reaches the
    /// renderer. The minting side must open the same inode with the same size and modification
    /// time, so a file swapped in at the same path is refused. This is inode, size and time
    /// identity, not a content hash. An archived chat stays readable.
    pub fn personal_document_grant(
        &self,
        store: &Store,
        target: &Target<'_>,
    ) -> Result<PersonalDocumentGrant, ServiceError> {
        let scope = self.personal_scope(store, target.user, target.thread)?;
        let candidate = self.candidate(store, target, &scope)?;
        let PersonalResourceTarget::File { relative } = &candidate.target else {
            return Err(not_found());
        };
        let pinned = pin_regular_file(&scope.folder, std::path::Path::new(relative))
            .ok_or_else(not_found)?;
        let (device, inode, size, modified_ns) = pinned.identity().ok_or_else(not_found)?;
        Ok(PersonalDocumentGrant {
            path: scope.folder.join(relative),
            device,
            inode,
            size,
            modified_ns,
        })
    }

    fn candidate(
        &self,
        store: &Store,
        target: &Target<'_>,
        scope: &Scope,
    ) -> Result<PersonalResourceCandidate, ServiceError> {
        if target.resource_id.is_empty() || target.resource_id.len() > 128 {
            return Err(not_found());
        }
        let found = match target.claim {
            None => {
                super::personal_markdown::known_document(
                    &scope.folder,
                    target.thread,
                    target.resource_id,
                )
                .or_else(|| {
                    resources::discover_by_id(&scope.folder, target.resource_id, READ_BUDGET)
                })
                .or_else(|| {
                    // An ordinary Task file: owned by the chat, tied to no worker.
                    resources::task_files(&scope.folder, target.thread, READ_BUDGET)
                        .0
                        .into_iter()
                        .find(|candidate| candidate.descriptor.resource_id == target.resource_id)
                })
            }
            Some(claim) => {
                let run = store
                    .thread_orchestration(target.user, target.thread, target.now_ms)
                    .map_err(internal)?
                    .ok_or_else(not_found)?;
                self.resolve_personal_resource(
                    store,
                    target.user,
                    target.thread,
                    &run.run_id,
                    &PersonalResourceLookup {
                        worker_id: &claim.worker_id,
                        generation: claim.generation,
                        report_revision: claim.report_revision,
                        resource_id: target.resource_id,
                    },
                )
                .map_err(internal)?
            }
        };
        found.ok_or_else(not_found)
    }
}

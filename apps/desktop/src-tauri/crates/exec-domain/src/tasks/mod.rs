//! Portable managed Task scope ownership and query operations.

mod archive;
mod load;
mod personal_list;
mod personal_manifests;
mod personal_markdown;
mod personal_open;
mod personal_open_types;
mod personal_open_view;
mod personal_receipts;
mod personal_resources;
mod personal_save;
mod service;

#[cfg(all(test, unix))]
mod model_discovery_tests;

#[cfg(test)]
mod personal_receipt_tests;

#[cfg(test)]
mod personal_draft_tests;
#[cfg(test)]
mod personal_editor_tests;

#[cfg(test)]
mod personal_inventory_tests;

#[cfg(test)]
mod personal_save_tests;

#[cfg(test)]
mod personal_open_guard_tests;

#[cfg(test)]
mod personal_open_tests;

#[cfg(test)]
mod personal_resource_tests;

#[cfg(test)]
mod personal_manifest_tests;

#[cfg(test)]
mod personal_manifest_hardening_tests;

#[cfg(test)]
mod personal_manifest_discovery_tests;

#[cfg(test)]
mod personal_tests;
#[cfg(test)]
mod tests;

pub use archive::{
    archive_task_conversation_for_user, ArchivedTaskResult, TaskArchiveCloseFuture,
    TaskArchiveLease, TaskArchiveSupervisor,
};
pub use load::{load_archived_tasks_for_user, load_tasks_for_user};
pub use personal_list::MAX_PAGE as PERSONAL_RESOURCE_PAGE;
pub use personal_open::{
    PersonalDocumentGrant, SaveExpectation as PersonalSaveExpectation, Target as PersonalTarget,
};
pub use personal_open_types::{
    ClaimView, PersonalAccess, PersonalAdmission, PersonalClaim, PersonalResourceItem,
    PersonalResourceList, PersonalResourceOpened, PersonalResourceSaved,
};
pub use personal_resources::{
    PersonalResourceCandidate, PersonalResourceLookup, PersonalResourceTarget,
};
pub use service::TaskService;

#[cfg(test)]
mod archival_lease_tests;

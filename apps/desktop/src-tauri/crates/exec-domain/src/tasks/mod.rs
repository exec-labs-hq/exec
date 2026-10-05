//! Portable managed Task scope ownership and query operations.

mod archive;
mod load;
mod service;

#[cfg(test)]
mod tests;

pub use archive::{
    archive_task_conversation_for_user, ArchivedTaskResult, TaskArchiveCloseFuture,
    TaskArchiveLease, TaskArchiveSupervisor,
};
pub use load::{load_archived_tasks_for_user, load_tasks_for_user};
pub use service::TaskService;

#[cfg(test)]
mod archival_lease_tests;

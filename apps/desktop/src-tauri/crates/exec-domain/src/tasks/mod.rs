//! Portable managed Task scope ownership and query operations.

mod archive;
mod load;
mod service;

#[cfg(test)]
mod tests;

pub use archive::{archive_task_conversation_for_user, ArchivedTaskResult, TaskArchiveSupervisor};
pub use load::load_tasks_for_user;
pub use service::TaskService;

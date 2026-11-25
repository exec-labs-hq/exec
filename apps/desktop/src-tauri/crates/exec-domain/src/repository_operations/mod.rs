//! Portable repository mutation workflows.
//!
//! This area owns Git/process sequencing, durable repository state, and
//! compensation. Hosts provide only user-visible operation delivery and the
//! few screen-bound archive actions through narrow capabilities.

use std::env;
use std::ffi::OsString;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;

use crate::event_sink::EventSink;
use crate::operation::policy;
use crate::operation::process::{self, ProcessFailure, ProcessFailureKind, ProcessSpec};
use crate::operation::{
    OperationCancellation, OperationKind, OperationSnapshot, OperationState, Operations,
};
use crate::paths::{PrivateRoots, VisibleRoots};
use crate::pty::PtyManager;
use crate::reliability::ServiceError;
use crate::store::{Repository, Store, Thread, ThreadKind};

mod archive;
mod archive_finalization;
mod archive_missing;
mod archive_recovery;
mod archive_task;
mod clone;
mod delete_archive;
mod delete_archive_files;
mod delete_archive_git;
mod delete_task_archive;
mod git_runner;
mod ids;
mod inactive_worktree;
mod inactive_worktree_git;
mod names;
mod register;
mod registration;
mod repository_state;
mod requirements;
mod restore_archive;
mod restore_archive_git;
mod restore_archive_leftovers;
mod restore_archive_paths;
mod restore_task_archive;
mod scaffold;
mod scaffold_support;
mod support;
mod toolchain;
mod worktree;
mod worktree_base;
mod worktree_request;
mod worktree_request_store;
#[cfg(test)]
mod worktree_request_tests;

pub use archive::start_archive_worktree;
pub use clone::start_clone;
pub use delete_archive::start_delete_archived_worktree;
pub use delete_task_archive::start_delete_archived_task;
pub use inactive_worktree::InactiveWorktreeArchive;
pub use register::start_register_repository;
pub use requirements::{check_scaffold_requirements, start_install_scaffold_requirement};
pub use restore_archive::start_restore_archived_worktree;
pub use restore_task_archive::restore_archived_task;
pub use scaffold::start_scaffold;
pub use scaffold_support::ScaffoldRequirements;
pub use worktree::start_create_worktree;

use git_runner::git_command;
use ids::gen_thread_id;
use names::{repository_name, validate_repository_name, validate_template_repository_name};
use registration::register_path;
use repository_state::{cleanup_created_repository, ensure_repository, is_repository};
use scaffold_support::{create_empty_repository, supported_template};
use support::{
    accept, cleanup_owned, cleanup_warning, db_error, finish_failure, finish_success, io_error,
    process_terminal, progress_callback, safe_error,
};
use toolchain::{
    available_runtime_installer, require_developer_tool, resolve_developer_tool,
    runtime_install_command, scaffold_setup_failure, tool_command,
};
use worktree_base::resolve_worktree_base;
pub use worktree_base::{remote_default_branch, valid_branch_name};

/// Boxed asynchronous admission result for the archive lifecycle capability.
pub type ArchiveAdmissionFuture<'a> =
    Pin<Box<dyn Future<Output = Result<Box<dyn ArchiveLease>, ServiceError>> + Send + 'a>>;

/// Owns shell-bound work that must complete before a worktree is archived.
///
/// The returned lease is held by the domain until its durable archive result
/// is terminal. It closes the admission gate before session shutdown and
/// prevents a newly admitted coding turn from racing a deleted worktree.
pub trait ArchiveSupervisor: Send + Sync {
    fn admit_thread_archive<'a>(
        &'a self,
        user_id: &'a str,
        thread_id: &'a str,
    ) -> ArchiveAdmissionFuture<'a>;

    fn close_thread_sessions<'a>(
        &'a self,
        user_id: String,
        thread_id: String,
    ) -> Pin<Box<dyn Future<Output = Result<(), ServiceError>> + Send + 'a>>;
}

/// Marker that preserves exclusive archive admission until final settlement.
pub trait ArchiveLease: Send {}

#[cfg(test)]
mod archive_tests;
#[cfg(test)]
mod tests;

#[cfg(test)]
mod archive_test_support;
#[cfg(test)]
mod delete_archive_tests;
#[cfg(test)]
mod restore_archive_tests;

//! Repository mutation workflows and their owner-scoped operation delivery.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use exec_domain::harness_host::runtime::{close_thread_sessions_for_archive, HarnessHostRuntime};
use exec_domain::reliability::ServiceError;
use exec_domain::repository_operations::{ArchiveLease, ArchiveSupervisor};
use serde::Deserialize;

use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "check_scaffold_requirements"
            | "start_install_scaffold_requirement"
            | "start_clone"
            | "start_register_repository"
            | "start_scaffold"
            | "start_create_worktree"
            | "start_archive_worktree"
            | "start_delete_archived_worktree"
            | "start_delete_archived_task"
            | "restore_archived_task"
            | "start_restore_archived_worktree"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let operations = services
        .operations
        .for_request(&context.principal.user_id, &context.subscriber_id);
    let user_id = context.principal.user_id.clone();
    match name {
        "check_scaffold_requirements" => {
            let args: TemplateArgs = decode(payload)?;
            to_json(
                &exec_domain::repository_operations::check_scaffold_requirements(args.template)?,
            )
        }
        "start_install_scaffold_requirement" => {
            let args: InstallArgs = decode(payload)?;
            to_json(&services.runtime.block_on(
                exec_domain::repository_operations::start_install_scaffold_requirement(
                    operations,
                    args.requirement,
                    args.installer,
                ),
            )?)
        }
        "start_clone" => {
            let args: CloneArgs = decode(payload)?;
            to_json(
                &services
                    .runtime
                    .block_on(exec_domain::repository_operations::start_clone(
                        operations,
                        args.url,
                        args.location,
                        services.store.clone(),
                        user_id,
                    ))?,
            )
        }
        "start_register_repository" => {
            let args: PathArgs = decode(payload)?;
            to_json(&services.runtime.block_on(
                exec_domain::repository_operations::start_register_repository(
                    operations,
                    args.path,
                    services.store.clone(),
                    user_id,
                ),
            )?)
        }
        "start_scaffold" => {
            let args: ScaffoldArgs = decode(payload)?;
            to_json(&services.runtime.block_on(
                exec_domain::repository_operations::start_scaffold(
                    operations,
                    args.name,
                    args.parent,
                    args.template,
                    services.store.clone(),
                    user_id,
                ),
            )?)
        }
        "start_create_worktree" => {
            let args: CreateWorktreeArgs = decode(payload)?;
            to_json(&services.runtime.block_on(
                exec_domain::repository_operations::start_create_worktree(
                    operations,
                    services.visible_roots.clone(),
                    args.repository_id,
                    args.title,
                    args.request_id,
                    services.store.clone(),
                    user_id,
                ),
            )?)
        }
        "restore_archived_task" => {
            let args: ArchivedTaskArgs = decode(payload)?;
            services
                .runtime
                .block_on(exec_domain::repository_operations::restore_archived_task(
                    Arc::new(DaemonArchiveSupervisor {
                        runtime: services.harness.clone(),
                    }),
                    services.store.clone(),
                    user_id,
                    args.conversation_id,
                ))
        }
        "start_restore_archived_worktree" => {
            let args: ArchiveArgs = decode(payload)?;
            to_json(&services.runtime.block_on(
                exec_domain::repository_operations::start_restore_archived_worktree(
                    operations,
                    Arc::new(DaemonArchiveSupervisor {
                        runtime: services.harness.clone(),
                    }),
                    services.visible_roots.clone(),
                    services.private_roots.clone(),
                    args.thread_id,
                    services.store.clone(),
                    user_id,
                ),
            )?)
        }
        "start_delete_archived_task" => {
            let args: ArchivedTaskArgs = decode(payload)?;
            let snapshot = services.runtime.block_on(
                exec_domain::repository_operations::start_delete_archived_task(
                    operations,
                    Arc::new(DaemonArchiveSupervisor {
                        runtime: services.harness.clone(),
                    }),
                    services.private_roots.clone(),
                    services.store.clone(),
                    user_id,
                    args.conversation_id,
                ),
            )?;
            to_json(&snapshot)
        }
        "start_delete_archived_worktree" => {
            let args: ArchiveArgs = decode(payload)?;
            let supervisor = Arc::new(DaemonArchiveSupervisor {
                runtime: services.harness.clone(),
            });
            to_json(&services.runtime.block_on(
                exec_domain::repository_operations::start_delete_archived_worktree(
                    operations,
                    supervisor,
                    services.events.clone(),
                    services.private_roots.clone(),
                    services.visible_roots.clone(),
                    args.thread_id,
                    services.store.clone(),
                    user_id,
                    services.ptys.clone(),
                ),
            )?)
        }
        "start_archive_worktree" => {
            let args: ArchiveArgs = decode(payload)?;
            let supervisor = Arc::new(DaemonArchiveSupervisor {
                runtime: services.harness.clone(),
            });
            to_json(&services.runtime.block_on(
                exec_domain::repository_operations::start_archive_worktree(
                    operations,
                    supervisor,
                    services.events.clone(),
                    services.private_roots.clone(),
                    args.thread_id,
                    services.store.clone(),
                    user_id,
                    services.ptys.clone(),
                ),
            )?)
        }
        other => Err(unsupported(other)),
    }
}

struct DaemonArchiveSupervisor {
    runtime: Arc<HarnessHostRuntime>,
}

struct DaemonArchiveLease {
    _guard: tokio::sync::OwnedRwLockWriteGuard<()>,
}

impl ArchiveLease for DaemonArchiveLease {}

impl ArchiveSupervisor for DaemonArchiveSupervisor {
    fn admit_thread_archive<'a>(
        &'a self,
        user_id: &'a str,
        thread_id: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<Box<dyn ArchiveLease>, ServiceError>> + Send + 'a>>
    {
        Box::pin(async move {
            let guard = self.runtime.admit_thread_archive(user_id, thread_id).await;
            Ok(Box::new(DaemonArchiveLease { _guard: guard }) as Box<dyn ArchiveLease>)
        })
    }

    fn close_thread_sessions<'a>(
        &'a self,
        user_id: String,
        thread_id: String,
    ) -> Pin<Box<dyn Future<Output = Result<(), ServiceError>> + Send + 'a>> {
        Box::pin(close_thread_sessions_for_archive(
            self.runtime.clone(),
            user_id,
            thread_id,
        ))
    }
}

#[derive(Deserialize)]
struct TemplateArgs {
    template: String,
}

#[derive(Deserialize)]
struct InstallArgs {
    requirement: String,
    installer: String,
}

#[derive(Deserialize)]
struct CloneArgs {
    url: String,
    location: String,
}

#[derive(Deserialize)]
struct PathArgs {
    path: String,
}

#[derive(Deserialize)]
struct ScaffoldArgs {
    name: String,
    parent: String,
    template: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CreateWorktreeArgs {
    repository_id: String,
    title: String,
    #[serde(default)]
    request_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ArchiveArgs {
    thread_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ArchivedTaskArgs {
    conversation_id: String,
}

//! Managed Task queries and archival.

use std::sync::Arc;

use exec_domain::harness_host::runtime::{close_conversation_for_archive, HarnessHostRuntime};
use exec_domain::reliability::ServiceError;
use exec_domain::tasks::{
    archive_task_conversation_for_user, load_archived_tasks_for_user, load_tasks_for_user,
    TaskArchiveCloseFuture, TaskArchiveLease, TaskArchiveSupervisor,
};
use serde::Deserialize;

use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(name, "load_tasks" | "archive_task_conversation")
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let principal = &context.principal;
    match name {
        "load_tasks" => {
            let args: LoadArgs = decode(payload)?;
            let page = if args.archived {
                load_archived_tasks_for_user(
                    &services.store,
                    &principal.user_id,
                    args.cursor.as_deref(),
                    args.limit,
                )?
            } else {
                load_tasks_for_user(
                    &services.tasks,
                    &services.store,
                    &principal.user_id,
                    args.cursor.as_deref(),
                    args.limit,
                )?
            };
            to_json(&page)
        }
        "archive_task_conversation" => {
            let args: ArchiveArgs = decode(payload)?;
            let supervisor = DaemonTaskArchiveSupervisor {
                runtime: services.harness.clone(),
            };
            let archived = services
                .runtime
                .block_on(archive_task_conversation_for_user(
                    &supervisor,
                    services.store.clone(),
                    principal.user_id.clone(),
                    args.conversation_id,
                ))?;
            to_json(&archived)
        }
        other => Err(unsupported(other)),
    }
}

struct DaemonTaskArchiveLease {
    _guard: tokio::sync::OwnedRwLockWriteGuard<()>,
}
impl TaskArchiveLease for DaemonTaskArchiveLease {}

struct DaemonTaskArchiveSupervisor {
    runtime: Arc<HarnessHostRuntime>,
}

impl TaskArchiveSupervisor for DaemonTaskArchiveSupervisor {
    fn close_task_conversation<'a>(
        &'a self,
        user_id: &'a str,
        thread_id: &'a str,
        conversation_id: &'a str,
    ) -> TaskArchiveCloseFuture<'a> {
        Box::pin(async move {
            let guard = self.runtime.admit_thread_archive(user_id, thread_id).await;
            close_conversation_for_archive(
                self.runtime.clone(),
                user_id.to_owned(),
                conversation_id.to_owned(),
            )
            .await?;
            Ok(Box::new(DaemonTaskArchiveLease { _guard: guard }) as Box<dyn TaskArchiveLease>)
        })
    }
}

#[derive(Deserialize)]
struct LoadArgs {
    cursor: Option<String>,
    limit: i64,
    #[serde(default)]
    archived: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ArchiveArgs {
    conversation_id: String,
}

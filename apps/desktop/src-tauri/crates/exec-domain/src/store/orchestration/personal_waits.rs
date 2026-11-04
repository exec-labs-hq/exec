//! Personal-only queue facts composed from native receipts and write leases.
use super::{
    delegate_receipts,
    identity::{agent_by_id, agent_by_path},
    lease::holder,
    types::WorkerView,
};
use crate::orchestration::address::AgentPath;
use crate::orchestration::role_snapshot::RoleSnapshot;
use crate::orchestration::types::SwarmIsolation;
use crate::store::{db_error, Store};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PersonalWaitKind {
    WriterBusy,
    DependencyPending,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalWaitingOn {
    pub kind: PersonalWaitKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worker_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

impl Store {
    /// Called only after the personal receipt composition has checked ownership and purpose.
    pub(crate) fn personal_queue_waits(
        &self,
        user: &str,
        run: &str,
        now: i64,
        workers: &[WorkerView],
    ) -> Result<HashMap<String, PersonalWaitingOn>, String> {
        let db = self.lock_connection()?;
        let mut statement=db.prepare("SELECT queue_id,parent_worker_id,role_snapshot_json,isolation FROM orchestration_queued_requests WHERE user_id=?1 AND parent_run_id=?2").map_err(db_error)?;
        let queued = statement
            .query_map((user, run), |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        drop(statement);
        let mut result = HashMap::new();
        for (id, parent, snapshot, isolation) in queued {
            let receipt = delegate_receipts::of_queued(&db, &id, None)?;
            let (kind, target) = if receipt.reason_code.as_deref() == Some("dependency_pending") {
                let target = match receipt.waiting_on {
                    Some(path) => agent_by_path(
                        &db,
                        run,
                        &AgentPath::parse(&path)
                            .map_err(|_| "A stored worker path is invalid.".to_string())?,
                    )?
                    .map(|a| a.worker_id),
                    None => None,
                };
                (PersonalWaitKind::DependencyPending, target)
            } else {
                let role = RoleSnapshot::from_json(&snapshot)?;
                if isolation != "shared"
                    || role.isolation != SwarmIsolation::Shared
                    || role.mutation != super::MutationCapability::Mutating
                {
                    continue;
                }
                let Some(parent) = agent_by_id(&db, &parent)? else {
                    continue;
                };
                let Some(lease) = holder(&db, &parent.worktree_key, now)? else {
                    continue;
                };
                (PersonalWaitKind::WriterBusy, Some(lease.worker_id))
            };
            let title = target
                .as_ref()
                .and_then(|id| workers.iter().find(|w| &w.id == id))
                .map(|w| w.title.clone());
            result.insert(
                format!("queued_{id}"),
                PersonalWaitingOn {
                    kind,
                    worker_id: target,
                    title,
                },
            );
        }
        Ok(result)
    }
}

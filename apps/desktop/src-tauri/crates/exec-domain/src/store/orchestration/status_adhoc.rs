//! Durable ad-hoc worker Save-as-Role state, Run item-budget updates, and children paging.

use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};

use super::super::identity::agent_by_path;
use super::super::status_roster::{children, digest, DigestRow, PageCursor, RosterRow};
use super::{ROSTER_PAGE, ROSTER_PAGE_MAX};
use crate::orchestration::address::AgentPath;
use crate::orchestration::role_snapshot::RoleSnapshot;
use crate::store::{db_error, Store};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildrenPage {
    pub children: Vec<RosterRow>,
    pub digest: Vec<DigestRow>,
    pub page: Option<PageCursor>,
    pub has_more: bool,
    pub omitted_roster_rows: i64,
    /// How many more items this Run may accept. At zero the lead is refused until a person allows more.
    pub budget_left: i64,
}

type AdhocWorkerRow = (String, String, String, Option<String>, Option<String>);

#[derive(Debug, Clone)]
pub struct AdhocSaveTarget {
    pub thread_id: String,
    pub role_source: String,
    pub snapshot: RoleSnapshot,
    pub saved_role_id: Option<String>,
    pub request_id: String,
}

impl Store {
    #[allow(clippy::too_many_arguments)]
    pub fn orchestration_children_page(
        &self,
        user_id: &str,
        run_id: &str,
        parent_path: Option<&str>,
        state: Option<&str>,
        page: Option<PageCursor>,
        limit: Option<i64>,
        now_ms: i64,
    ) -> Result<ChildrenPage, String> {
        let guard = self.lock_connection()?;
        let owned: Option<i64> = guard
            .query_row(
                "SELECT 1 FROM runs WHERE id = ?1 AND user_id = ?2",
                params![run_id, user_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(db_error)?;
        if owned.is_none() {
            return Err("That run is unavailable.".into());
        }
        let target_path = AgentPath::parse(parent_path.unwrap_or("/root"))
            .map_err(|_| "That worker path is not valid.".to_string())?;
        let parent = agent_by_path(&guard, run_id, &target_path)?
            .ok_or_else(|| "That worker could not be found.".to_string())?;
        let budget_left = super::super::delegate_guards::budget_left(&guard, run_id)?.max(0);
        let narrowed = state.is_some();
        let max = if narrowed {
            ROSTER_PAGE_MAX
        } else {
            ROSTER_PAGE
        };
        let limit = limit.unwrap_or(max).clamp(1, max);
        let rows = children(
            &guard,
            &parent.worker_id,
            state,
            page.as_ref(),
            limit + 1,
            now_ms,
        )?;
        if narrowed || (rows.len() as i64) <= limit {
            let has_more = (rows.len() as i64) > limit;
            let items: Vec<RosterRow> = rows.into_iter().take(limit as usize).collect();
            let next_page = has_more
                .then(|| items.last().map(|r| (r.created_ms, r.worker_id.clone())))
                .flatten();
            return Ok(ChildrenPage {
                children: items,
                digest: Vec::new(),
                page: next_page,
                has_more,
                omitted_roster_rows: 0,
                budget_left,
            });
        }
        let digest = digest(&guard, &parent.worker_id, now_ms)?;
        let omitted_roster_rows = digest.iter().map(|d| d.count).sum();
        Ok(ChildrenPage {
            children: Vec::new(),
            digest,
            page: None,
            has_more: true,
            omitted_roster_rows,
            budget_left,
        })
    }

    pub fn prepare_adhoc_role_save(
        &self,
        user_id: &str,
        worker_id: &str,
        default_request_id: &str,
        now_ms: i64,
    ) -> Result<Option<AdhocSaveTarget>, String> {
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let row: Option<AdhocWorkerRow> = tx
            .query_row(
                "SELECT run.thread_id, w.role_source, w.role_snapshot_json,
                        w.saved_role_id, w.save_role_request_id
                 FROM orchestration_workers AS w
                 JOIN runs AS run ON run.id = w.run_id
                 WHERE w.id = ?1 AND run.user_id = ?2",
                params![worker_id, user_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((thread_id, role_source, snapshot_json, saved_role_id, existing_req_id)) = row
        else {
            return Ok(None);
        };
        let snapshot = RoleSnapshot::from_json(&snapshot_json)?;
        let request_id = match existing_req_id {
            Some(id) => id,
            None => {
                tx.execute(
                    "UPDATE orchestration_workers
                     SET save_role_request_id = ?2, updated_at_ms = ?3
                     WHERE id = ?1",
                    params![worker_id, default_request_id, now_ms],
                )
                .map_err(db_error)?;
                default_request_id.to_string()
            }
        };
        tx.commit().map_err(db_error)?;
        Ok(Some(AdhocSaveTarget {
            thread_id,
            role_source,
            snapshot,
            saved_role_id,
            request_id,
        }))
    }

    pub fn record_adhoc_saved_role(
        &self,
        user_id: &str,
        worker_id: &str,
        saved_role_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let updated = self
            .lock_connection()?
            .execute(
                "UPDATE orchestration_workers
                 SET saved_role_id = ?2, updated_at_ms = ?3
                 WHERE id = ?1
                   AND EXISTS (SELECT 1 FROM runs WHERE id = orchestration_workers.run_id AND user_id = ?4)",
                params![worker_id, saved_role_id, now_ms, user_id],
            )
            .map_err(db_error)?;
        Ok(updated > 0)
    }

    pub fn raise_run_item_budget(
        &self,
        user_id: &str,
        run_id: &str,
        requested: i64,
        now_ms: i64,
    ) -> Result<Option<(String, i64)>, String> {
        let add = requested.max(100);
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        tx.execute(
            "UPDATE runs
             SET item_budget = MIN(10000, item_budget + ?3), updated_at_ms = ?4
             WHERE id = ?1 AND user_id = ?2",
            params![run_id, user_id, add, now_ms],
        )
        .map_err(db_error)?;
        let updated: Option<(String, i64)> = tx
            .query_row(
                "SELECT thread_id, item_budget FROM runs WHERE id = ?1 AND user_id = ?2",
                params![run_id, user_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(updated)
    }
}

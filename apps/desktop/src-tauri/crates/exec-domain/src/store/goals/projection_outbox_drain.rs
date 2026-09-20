use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::{ClaimedGoalProjection, GoalProjectionTarget};
use crate::store::{db_error, Store};

pub const GOAL_PROJECTION_LEASE_MS: i64 = 30_000;
const MAX_PROJECTION_ATTEMPTS: i64 = 8;

fn backoff_ms(attempt: i64) -> i64 {
    1_000_i64
        .saturating_mul(2_i64.saturating_pow(attempt.clamp(0, 16) as u32))
        .min(60_000)
}

fn bounded_reason(code: &str) -> String {
    let value: String = code
        .chars()
        .filter(|character| {
            character.is_ascii_lowercase() || character.is_ascii_digit() || *character == '_'
        })
        .take(64)
        .collect();
    if value.is_empty() {
        "projection_failed".to_string()
    } else {
        value
    }
}

impl Store {
    /// Claim one queued projection while keeping one Goal's messages ordered.
    pub fn claim_goal_projection(
        &self,
        user_id: &str,
        organization_id: &str,
        worker_id: &str,
        now_ms: i64,
    ) -> Result<Option<ClaimedGoalProjection>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE goal_projection_outbox SET state='pending',claimed_by=NULL,lease_until_ms=NULL,
                   updated_at_ms=?1 WHERE state='claimed' AND lease_until_ms<=?1",
                [now_ms],
            )
            .map_err(db_error)?;
        let row: Option<(String, String, String, String, String, i64)> = transaction
            .query_row(
                "SELECT target_kind,target_id,organization_id,goal_id,payload,payload_version
                 FROM goal_projection_outbox AS outbox
                 WHERE outbox.state='pending' AND outbox.not_before_ms<=?1 AND outbox.user_id=?2
                   AND outbox.organization_id=?3
                   AND NOT EXISTS(SELECT 1 FROM goal_projection_outbox AS busy
                     WHERE busy.serial_key=outbox.serial_key AND busy.state='claimed')
                   AND (outbox.target_kind='goal' OR NOT EXISTS(
                     SELECT 1 FROM goal_projection_outbox AS prerequisite
                     WHERE prerequisite.serial_key=outbox.serial_key
                       AND prerequisite.target_kind='goal'
                   ))
                 ORDER BY outbox.created_at_ms,outbox.target_kind,outbox.target_id LIMIT 1",
                params![now_ms, user_id, organization_id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                    ))
                },
            )
            .optional()
            .map_err(db_error)?;
        let Some((kind, target_id, organization_id, goal_id, payload, payload_version)) = row
        else {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        };
        let claim_token = format!("{worker_id}:{}", uuid::Uuid::new_v4());
        transaction
            .execute(
                "UPDATE goal_projection_outbox SET state='claimed',claimed_by=?3,lease_until_ms=?4,
                   attempt=attempt+1,updated_at_ms=?5 WHERE target_kind=?1 AND target_id=?2",
                params![
                    &kind,
                    &target_id,
                    &claim_token,
                    now_ms + GOAL_PROJECTION_LEASE_MS,
                    now_ms
                ],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(Some(ClaimedGoalProjection {
            target: GoalProjectionTarget::parse(&kind)?,
            target_id,
            organization_id,
            goal_id,
            payload,
            payload_version,
            claim_token,
        }))
    }

    /// Settle a projection only when the acknowledged snapshot is still current.
    pub fn acknowledge_goal_projection(
        &self,
        projection: &ClaimedGoalProjection,
        now_ms: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        let deleted = connection
            .execute(
                "DELETE FROM goal_projection_outbox
                 WHERE target_kind=?1 AND target_id=?2 AND payload_version=?3
                   AND state='claimed' AND claimed_by=?4",
                params![
                    projection.target.as_str(),
                    projection.target_id,
                    projection.payload_version,
                    projection.claim_token,
                ],
            )
            .map_err(db_error)?;
        if deleted == 0 {
            connection
                .execute(
                    "UPDATE goal_projection_outbox SET state='pending',claimed_by=NULL,lease_until_ms=NULL,
                       attempt=0,not_before_ms=?3,updated_at_ms=?3
                     WHERE target_kind=?1 AND target_id=?2 AND payload_version>?4
                       AND state='claimed' AND claimed_by=?5",
                    params![
                        projection.target.as_str(),
                        projection.target_id,
                        now_ms,
                        projection.payload_version,
                        projection.claim_token,
                    ],
                )
                .map_err(db_error)?;
        }
        Ok(())
    }

    /// Record a finite failure without changing local Goal or Run truth.
    pub fn fail_goal_projection(
        &self,
        projection: &ClaimedGoalProjection,
        reason_code: &str,
        retryable: bool,
        now_ms: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        let attempt: Option<i64> = connection
            .query_row(
                "SELECT attempt FROM goal_projection_outbox
                 WHERE target_kind=?1 AND target_id=?2 AND payload_version=?3
                   AND state='claimed' AND claimed_by=?4",
                params![
                    projection.target.as_str(),
                    projection.target_id,
                    projection.payload_version,
                    projection.claim_token,
                ],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let Some(attempt) = attempt else {
            return Ok(());
        };
        let reason_code = bounded_reason(reason_code);
        if !retryable || attempt >= MAX_PROJECTION_ATTEMPTS {
            connection
                .execute(
                    "UPDATE goal_projection_outbox SET state='dead',claimed_by=NULL,lease_until_ms=NULL,
                       last_reason_code=?4,updated_at_ms=?5
                     WHERE target_kind=?1 AND target_id=?2 AND payload_version=?3
                       AND state='claimed' AND claimed_by=?6",
                    params![
                        projection.target.as_str(),
                        projection.target_id,
                        projection.payload_version,
                        reason_code,
                        now_ms,
                        projection.claim_token,
                    ],
                )
                .map_err(db_error)?;
            return Ok(());
        }
        connection
            .execute(
                "UPDATE goal_projection_outbox SET state='pending',claimed_by=NULL,lease_until_ms=NULL,
                   not_before_ms=?4,last_reason_code=?5,updated_at_ms=?6
                 WHERE target_kind=?1 AND target_id=?2 AND payload_version=?3
                   AND state='claimed' AND claimed_by=?7",
                params![
                    projection.target.as_str(),
                    projection.target_id,
                    projection.payload_version,
                    now_ms + backoff_ms(attempt),
                    reason_code,
                    now_ms,
                    projection.claim_token,
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }
}

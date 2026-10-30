//! Delivery-pump claims, single-interrupt recovery, and recipient lane state (`O4.6`, `O4.7`, `OR.9`, `OR.10`).

use rusqlite::{params, Connection, OptionalExtension, Params, Row, TransactionBehavior};

use super::envelopes::envelopes;
use super::message_rows::{read_message, MessageRow, COLUMNS};
use super::system_message::{post, Notice};
use crate::orchestration::envelope::Envelope;
use crate::orchestration::message::SystemEvent;
use crate::store::{db_error, Store};

pub const DELIVERY_CLAIM_TIMEOUT_MS: i64 = 300_000;
pub const PARENT_NOTIFICATION_BATCH_MS: i64 = 2_000;
pub const RESULT_EXCERPT_MAX_CHARS: usize = 4_000;
pub const LANE_D_RATE_WINDOW_MS: i64 = 10_000;
pub const INTERRUPT_UNCERTAIN_NOTE: &str = "the interrupt may already have been applied";

const STALE_SQL: &str = "UPDATE orchestration_messages SET claim_token = NULL, claimed_at_ms = NULL WHERE delivered_at_ms IS NULL AND claim_token IS NOT NULL AND claimed_at_ms <= ?1";
const RECIPIENTS_SQL: &str = "SELECT to_worker_id FROM orchestration_messages WHERE delivered_at_ms IS NULL GROUP BY to_worker_id ORDER BY MIN(run_seq) ASC, to_worker_id ASC";
const CLAIM_SQL: &str = "UPDATE orchestration_messages SET claim_token = ?2, claimed_at_ms = ?3 WHERE message_id = ?1 AND delivered_at_ms IS NULL AND claim_token IS NULL";
const RELEASE_SQL: &str = "UPDATE orchestration_messages SET claim_token = NULL, claimed_at_ms = NULL, lane = COALESCE(?3, lane) WHERE message_id = ?1 AND claim_token = ?2";
const COMPLETE_SQL: &str = "UPDATE orchestration_messages SET delivered_at_ms = ?4, lane = ?3, claim_token = NULL, claimed_at_ms = NULL WHERE message_id = ?1 AND claim_token = ?2 AND delivered_at_ms IS NULL";
const INT_LOOKUP_SQL: &str = "SELECT run_id, to_worker_id, to_path, interrupt_started_at_ms FROM orchestration_messages WHERE message_id = ?1";
const INT_START_SQL: &str =
    "UPDATE orchestration_messages SET interrupt_started_at_ms = ?2 WHERE message_id = ?1";
const INT_UNCERTAIN_SQL: &str =
    "UPDATE orchestration_messages SET delivery_uncertain = 1 WHERE message_id = ?1";
const INT_NOTE_DONE_SQL: &str = "UPDATE orchestration_messages SET delivered_at_ms = COALESCE(delivered_at_ms, ?3), lane = COALESCE(lane, 'wake') WHERE run_id = ?1 AND idempotency_key = ?2";
const OBS_REASON_SQL: &str = "UPDATE orchestration_worker_observations SET reason_code = ?3 WHERE worker_id = ?1 AND generation = ?2 AND sequence = (SELECT MAX(sequence) FROM orchestration_worker_observations WHERE worker_id = ?1 AND generation = ?2)";
const RECIPIENT_SQL: &str = "SELECT w.id, w.state, COALESCE(w.turn_phase, 'running'), w.current_generation, a.interface_mode, a.harness_id, a.child_conversation_id, a.terminal_slot_id, a.activity_state, (SELECT reason_code FROM orchestration_worker_observations WHERE worker_id = w.id AND generation = w.current_generation ORDER BY sequence DESC LIMIT 1), EXISTS(SELECT 1 FROM mcp_conversation_capabilities WHERE revoked_at_ms IS NULL AND orchestration IN ('member', 'delegate') AND (conversation_id = w.id OR (a.child_conversation_id IS NOT NULL AND conversation_id = a.child_conversation_id))), (SELECT MAX(delivered_at_ms) FROM orchestration_messages WHERE to_worker_id = w.id AND lane = 'pty_input') FROM orchestration_workers AS w LEFT JOIN orchestration_worker_attempts AS a ON a.worker_id = w.id AND a.generation = w.current_generation WHERE w.id = ?1";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryLane {
    InBand,
    Steer,
    Wake,
    PtyInput,
}

impl DeliveryLane {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::InBand => "in_band",
            Self::Steer => "steer",
            Self::Wake => "wake",
            Self::PtyInput => "pty_input",
        }
    }
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "in_band" => Some(Self::InBand),
            "steer" => Some(Self::Steer),
            "wake" => Some(Self::Wake),
            "pty_input" => Some(Self::PtyInput),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InterruptGuardOutcome {
    FirstInterrupt,
    RecoveredUncertain,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingDeliveryRow {
    pub row: MessageRow,
    pub envelope: Envelope,
    pub lane: Option<DeliveryLane>,
    pub claim_token: Option<String>,
    pub interrupt_started_at_ms: Option<i64>,
    pub delivery_uncertain: bool,
    pub delivered_at_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecipientDeliveryState {
    pub worker_id: String,
    pub state: String,
    pub turn_phase: String,
    pub current_generation: i64,
    pub interface_mode: Option<String>,
    pub harness_id: Option<String>,
    pub child_conversation_id: Option<String>,
    pub terminal_slot_id: Option<String>,
    pub activity_state: Option<String>,
    pub prompt_kind: Option<String>,
    pub has_active_mcp_tools: bool,
    pub last_pty_input_at_ms: Option<i64>,
}

type RawMeta = (
    MessageRow,
    Option<DeliveryLane>,
    Option<String>,
    Option<i64>,
    bool,
    Option<i64>,
);

fn read_raw(row: &Row<'_>) -> rusqlite::Result<RawMeta> {
    let lane = row
        .get::<_, Option<String>>(25)?
        .as_deref()
        .and_then(DeliveryLane::parse);
    Ok((
        read_message(row)?,
        lane,
        row.get(26)?,
        row.get(27)?,
        row.get(28)?,
        row.get(29)?,
    ))
}

fn query_delivery_rows(
    conn: &Connection,
    where_sql: &str,
    arg: &str,
) -> Result<Vec<PendingDeliveryRow>, String> {
    let sql = format!("SELECT {COLUMNS}, lane, claim_token, interrupt_started_at_ms, delivery_uncertain, delivered_at_ms FROM orchestration_messages WHERE {where_sql}");
    let raw: Vec<RawMeta> = conn
        .prepare(&sql)
        .map_err(db_error)?
        .query_map(params![arg], read_raw)
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?;
    let rows: Vec<MessageRow> = raw.iter().map(|r| r.0.clone()).collect();
    let envs = envelopes(conn, &rows)?;
    Ok(raw
        .into_iter()
        .zip(envs)
        .map(|(r, envelope)| PendingDeliveryRow {
            row: r.0,
            envelope,
            lane: r.1,
            claim_token: r.2,
            interrupt_started_at_ms: r.3,
            delivery_uncertain: r.4,
            delivered_at_ms: r.5,
        })
        .collect())
}

impl Store {
    fn exec_one(&self, sql: &str, p: impl Params) -> Result<bool, String> {
        Ok(self.lock_connection()?.execute(sql, p).map_err(db_error)? == 1)
    }

    pub fn release_stale_delivery_claims(&self, now_ms: i64) -> Result<usize, String> {
        let cutoff = now_ms.saturating_sub(DELIVERY_CLAIM_TIMEOUT_MS);
        self.lock_connection()?
            .execute(STALE_SQL, params![cutoff])
            .map_err(db_error)
    }

    pub fn undelivered_recipients(&self) -> Result<Vec<String>, String> {
        let guard = self.lock_connection()?;
        guard
            .prepare(RECIPIENTS_SQL)
            .map_err(db_error)?
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)
    }

    pub fn undelivered_messages_for_recipient(
        &self,
        to_worker_id: &str,
    ) -> Result<Vec<PendingDeliveryRow>, String> {
        let guard = self.lock_connection()?;
        query_delivery_rows(
            &guard,
            "to_worker_id = ?1 AND delivered_at_ms IS NULL ORDER BY run_seq ASC",
            to_worker_id,
        )
    }

    pub fn delivery_row_by_id(
        &self,
        message_id: &str,
    ) -> Result<Option<PendingDeliveryRow>, String> {
        let guard = self.lock_connection()?;
        Ok(query_delivery_rows(&guard, "message_id = ?1", message_id)?
            .into_iter()
            .next())
    }
    pub fn claim_delivery_row(&self, id: &str, token: &str, now_ms: i64) -> Result<bool, String> {
        self.exec_one(CLAIM_SQL, params![id, token, now_ms])
    }
    pub fn release_delivery_claim(
        &self,
        id: &str,
        token: &str,
        fallback: Option<DeliveryLane>,
    ) -> Result<bool, String> {
        self.exec_one(
            RELEASE_SQL,
            params![id, token, fallback.map(DeliveryLane::as_str)],
        )
    }
    pub fn mark_delivery_completed(
        &self,
        id: &str,
        token: &str,
        lane: DeliveryLane,
        now_ms: i64,
    ) -> Result<bool, String> {
        self.exec_one(COMPLETE_SQL, params![id, token, lane.as_str(), now_ms])
    }

    pub fn begin_or_recover_interrupt(
        &self,
        message_id: &str,
        now_ms: i64,
    ) -> Result<InterruptGuardOutcome, String> {
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let (run_id, to_wid, to_path, started): (String, String, String, Option<i64>) = tx
            .query_row(INT_LOOKUP_SQL, params![message_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .map_err(db_error)?;
        if started.is_none() {
            tx.execute(INT_START_SQL, params![message_id, now_ms])
                .map_err(db_error)?;
            tx.commit().map_err(db_error)?;
            return Ok(InterruptGuardOutcome::FirstInterrupt);
        }
        tx.execute(INT_UNCERTAIN_SQL, params![message_id])
            .map_err(db_error)?;
        let key = format!("interrupt-uncertain:{message_id}");
        post(
            &tx,
            &Notice {
                run_id: &run_id,
                to_worker_id: &to_wid,
                to_path: &to_path,
                about_worker_id: &to_wid,
                event: SystemEvent::Interrupted,
                text: INTERRUPT_UNCERTAIN_NOTE,
                key: &key,
                now_ms,
            },
        )?;
        tx.execute(INT_NOTE_DONE_SQL, params![&run_id, &key, now_ms])
            .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(InterruptGuardOutcome::RecoveredUncertain)
    }

    pub fn recipient_delivery_state(
        &self,
        worker_id: &str,
    ) -> Result<Option<RecipientDeliveryState>, String> {
        self.lock_connection()?
            .query_row(RECIPIENT_SQL, params![worker_id], |r| {
                Ok(RecipientDeliveryState {
                    worker_id: r.get(0)?,
                    state: r.get(1)?,
                    turn_phase: r.get(2)?,
                    current_generation: r.get(3)?,
                    interface_mode: r.get(4)?,
                    harness_id: r.get(5)?,
                    child_conversation_id: r.get(6)?,
                    terminal_slot_id: r.get(7)?,
                    activity_state: r.get(8)?,
                    prompt_kind: r.get(9)?,
                    has_active_mcp_tools: r.get(10)?,
                    last_pty_input_at_ms: r.get(11)?,
                })
            })
            .optional()
            .map_err(db_error)
    }

    pub fn set_terminal_prompt_state(
        &self,
        worker_id: &str,
        generation: i64,
        activity_state: &str,
        prompt_kind: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let changed =
            self.record_terminal_activity(worker_id, generation, activity_state, now_ms)?;
        self.exec_one(OBS_REASON_SQL, params![worker_id, generation, prompt_kind])?;
        Ok(changed)
    }
}

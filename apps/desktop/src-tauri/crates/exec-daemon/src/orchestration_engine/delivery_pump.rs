//! 4-lane live delivery pump (`O4.6`, `O4.7`, `OR.9`, `OR.10`).

use exec_domain::orchestration::message::{MessageKind, SenderKind};
use exec_domain::store::orchestration::{
    undelivered_messages, undelivered_wake_messages, MessageRow,
};
use exec_domain::store::Store;

use super::delivery_render::render_row;
use super::executor_managed::{
    mid_turn_capability, InjectMessageRequest, InjectOutcome, MidTurnCapability,
};
use super::executor_select::SwarmExecutors;

#[path = "delivery_personal_settled.rs"]
mod settled;
#[path = "delivery_wake.rs"]
mod wake;

#[cfg(test)]
#[path = "delivery_personal_settled_tests.rs"]
mod personal_settled_tests;

pub const DELIVERY_CLAIM_TIMEOUT_MS: i64 = 300_000;
pub const PARENT_NOTIFICATION_BATCH_MS: i64 = 2_000;
pub const RESULT_EXCERPT_MAX_CHARS: usize = 4_000;
pub const LANE_D_RATE_WINDOW_MS: i64 = 10_000;
pub const LANE_D_MAX_BODY_CHARS: usize = 1_000;
pub const INTERRUPT_UNCERTAIN_NOTE: &str = "the interrupt may already have been applied";

const SYNC_ACKED_SQL: &str = "UPDATE orchestration_messages SET delivered_at_ms = ?1, lane = COALESCE(lane, 'in_band'), claim_token = NULL, claimed_at_ms = NULL WHERE delivered_at_ms IS NULL AND run_seq <= COALESCE((SELECT i.acked_through FROM orchestration_inboxes AS i WHERE i.worker_id = orchestration_messages.to_worker_id), 0)";
const STALE_SQL: &str = "UPDATE orchestration_messages SET claim_token = NULL, claimed_at_ms = NULL WHERE delivered_at_ms IS NULL AND claim_token IS NOT NULL AND claimed_at_ms <= ?1";
const RECIPIENTS_SQL: &str = "SELECT to_worker_id FROM orchestration_messages WHERE delivered_at_ms IS NULL GROUP BY to_worker_id ORDER BY MIN(run_seq) ASC, to_worker_id ASC";
const CLAIM_SQL: &str = "UPDATE orchestration_messages SET claim_token = ?2, claimed_at_ms = ?3 WHERE message_id = ?1 AND delivered_at_ms IS NULL AND claim_token IS NULL";
const RELEASE_SQL: &str = "UPDATE orchestration_messages SET claim_token = NULL, claimed_at_ms = NULL, lane = COALESCE(?3, lane) WHERE message_id = ?1 AND claim_token = ?2";
const COMPLETE_SQL: &str = "UPDATE orchestration_messages SET delivered_at_ms = ?4, lane = ?3, claim_token = NULL, claimed_at_ms = NULL WHERE message_id = ?1 AND claim_token = ?2 AND delivered_at_ms IS NULL";
const META_SQL: &str = "SELECT lane, interrupt_started_at_ms, delivery_uncertain, delivered_at_ms FROM orchestration_messages WHERE message_id = ?1";
const RECIPIENT_SQL: &str = "SELECT w.id, COALESCE(w.turn_phase, 'running'), w.current_generation, COALESCE(a.harness_id, ''), COALESCE(a.child_conversation_id, a.terminal_slot_id, w.id), ((CASE WHEN a.interface_mode = 'terminal' THEN 1 ELSE 0 END) | (CASE WHEN a.activity_state IN ('waiting_input', 'idle') AND (SELECT reason_code FROM orchestration_worker_observations WHERE worker_id = w.id AND generation = w.current_generation ORDER BY sequence DESC LIMIT 1) = 'composer' THEN 2 ELSE 0 END) | (CASE WHEN EXISTS(SELECT 1 FROM mcp_conversation_capabilities WHERE revoked_at_ms IS NULL AND orchestration IN ('member', 'delegate') AND (conversation_id = w.id OR (a.child_conversation_id IS NOT NULL AND conversation_id = a.child_conversation_id))) THEN 4 ELSE 0 END) | (CASE WHEN a.activity_state = 'waiting_input' AND (SELECT reason_code FROM orchestration_worker_observations WHERE worker_id = w.id AND generation = w.current_generation ORDER BY sequence DESC LIMIT 1) = 'permission' THEN 8 ELSE 0 END)), (SELECT MAX(delivered_at_ms) FROM orchestration_messages WHERE to_worker_id = w.id AND lane = 'pty_input') FROM orchestration_workers AS w LEFT JOIN orchestration_worker_attempts AS a ON a.worker_id = w.id AND a.generation = w.current_generation WHERE w.id = ?1 AND w.state = 'active'";
const INT_START_SQL: &str = "UPDATE orchestration_messages SET interrupt_started_at_ms = ?2 WHERE message_id = ?1 AND interrupt_started_at_ms IS NULL";
const INT_UNCERTAIN_SQL: &str =
    "UPDATE orchestration_messages SET delivery_uncertain = 1 WHERE message_id = ?1";
const INT_SEQ_SQL: &str = "UPDATE runs SET message_seq = message_seq + 1 WHERE id = (SELECT run_id FROM orchestration_messages WHERE message_id = ?1) AND NOT EXISTS(SELECT 1 FROM orchestration_messages WHERE message_id = 'msg_int_' || ?1)";
const INT_NOTE_SQL: &str = "INSERT OR IGNORE INTO orchestration_messages(message_id, run_id, run_seq, from_kind, from_worker_id, from_generation, from_path, to_worker_id, to_path, relation, kind, authority, re_message_id, interrupt, text, artifacts_json, idempotency_key, event, about_worker_id, delivered_at_ms, lane, created_at_ms) SELECT 'msg_int_' || m.message_id, m.run_id, (SELECT message_seq FROM runs WHERE id = m.run_id), 'system', m.to_worker_id, COALESCE(w.current_generation, 1), m.to_path, m.to_worker_id, m.to_path, 'system', 'status', 'advisory', m.message_id, 0, ?2, '[]', 'interrupt-uncertain:' || m.message_id, 'interrupted', m.to_worker_id, ?3, 'wake', ?3 FROM orchestration_messages AS m LEFT JOIN orchestration_workers AS w ON w.id = m.to_worker_id WHERE m.message_id = ?1";
const PHASE_SQL: &str = "UPDATE orchestration_workers SET turn_phase = ?2, idle_reason = ?3, updated_at_ms = ?4 WHERE id = ?1";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingDelivery {
    pub lane: Option<String>,
    pub interrupt_started_at_ms: Option<i64>,
    pub delivery_uncertain: bool,
    pub delivered_at_ms: Option<i64>,
}

type Rec = (String, String, i64, String, String, u8, Option<i64>);

fn claim(s: &Store, mid: &str, tok: &str, now_ms: i64) -> Result<bool, String> {
    let n = s
        .lock_connection()?
        .execute(CLAIM_SQL, (mid, tok, now_ms))
        .map_err(|e| e.to_string())?;
    Ok(n == 1)
}

fn release(s: &Store, mid: &str, tok: &str, lane: Option<&str>) -> Result<(), String> {
    s.lock_connection()?
        .execute(RELEASE_SQL, (mid, tok, lane))
        .map(|_| ())
        .map_err(|e| e.to_string())
}

fn complete(s: &Store, mid: &str, tok: &str, lane: &str, now: i64) -> Result<(), String> {
    s.lock_connection()?
        .execute(COMPLETE_SQL, (mid, tok, lane, now))
        .map(|_| ())
        .map_err(|e| e.to_string())
}

pub fn delivery_by_id(s: &Store, mid: &str) -> Result<Option<PendingDelivery>, String> {
    let c = s.lock_connection()?;
    Ok(c.query_row(META_SQL, (mid,), |r| {
        Ok(PendingDelivery {
            lane: r.get(0)?,
            interrupt_started_at_ms: r.get(1)?,
            delivery_uncertain: r.get(2)?,
            delivered_at_ms: r.get(3)?,
        })
    })
    .ok())
}

fn undelivered(s: &Store, wid: &str) -> Result<Vec<(MessageRow, Option<i64>)>, String> {
    let connection = s.lock_connection()?;
    undelivered_messages(&connection, wid, 200)
}

fn active_recipient(s: &Store, wid: &str) -> Result<Option<Rec>, String> {
    let c = s.lock_connection()?;
    Ok(c.query_row(RECIPIENT_SQL, (wid,), |r| {
        let a = (r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?);
        Ok((a.0, a.1, a.2, a.3, r.get(4)?, r.get(5)?, r.get(6)?))
    })
    .ok())
}

pub fn begin_or_recover_interrupt(s: &Store, mid: &str, now_ms: i64) -> Result<bool, String> {
    let mut g = s.lock_connection()?;
    let tx = g.transaction().map_err(|e| e.to_string())?;
    let n = tx
        .execute(INT_START_SQL, (mid, now_ms))
        .map_err(|e| e.to_string())?;
    if n == 0 {
        tx.execute(INT_UNCERTAIN_SQL, (mid,))
            .map_err(|e| e.to_string())?;
        tx.execute(INT_SEQ_SQL, (mid,)).map_err(|e| e.to_string())?;
        tx.execute(INT_NOTE_SQL, (mid, INTERRUPT_UNCERTAIN_NOTE, now_ms))
            .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(n == 1)
}

pub fn pass(s: &Store, ex: &SwarmExecutors, now_ms: i64) -> Result<u32, String> {
    let recipients: Vec<String> = {
        let c = s.lock_connection()?;
        c.execute(SYNC_ACKED_SQL, (now_ms,))
            .map_err(|e| e.to_string())?;
        c.execute(STALE_SQL, (now_ms - DELIVERY_CLAIM_TIMEOUT_MS,))
            .map_err(|e| e.to_string())?;
        let mut st = c.prepare(RECIPIENTS_SQL).map_err(|e| e.to_string())?;
        let rows = st.query_map([], |r| r.get(0)).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    let mut delivered = 0u32;
    for wid in recipients {
        let Some(rec) = active_recipient(s, &wid)? else {
            continue;
        };
        // External roots have a passive MCP inbox. Never wake or inject into an IDE process.
        let external = s.lock_connection()?.query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_worker_attempts WHERE worker_id=?1 AND generation=?2 AND interface_mode='external')",
            (&wid, rec.2), |row| row.get::<_, bool>(0)).map_err(|error| error.to_string())?;
        if external {
            continue;
        }
        delivered += if (rec.5 & 1) != 0 {
            pump_terminal(s, ex, &rec, now_ms)?
        } else {
            pump_managed(s, ex, &rec, now_ms)?
        };
    }
    Ok(delivered)
}

fn pump_terminal(s: &Store, ex: &SwarmExecutors, rec: &Rec, now: i64) -> Result<u32, String> {
    let (ready, has_cap, perm, mut last_pty) =
        ((rec.5 & 2) != 0, (rec.5 & 4) != 0, (rec.5 & 8) != 0, rec.6);
    let rows = undelivered(s, &rec.0)?;
    let mut delivered = 0u32;
    for (e, _) in &rows {
        let user_perm = perm && e.from_kind == SenderKind::User && e.kind == MessageKind::Answer;
        if has_cap && !user_perm {
            let tok = format!("claim-{}-{now}", e.message_id);
            if claim(s, &e.message_id, &tok, now)? {
                release(s, &e.message_id, &tok, Some("in_band"))?;
            }
            continue;
        }
        if !matches!(e.kind, MessageKind::Directive | MessageKind::Answer) {
            continue;
        }
        let tok = format!("claim-{}-{now}", e.message_id);
        let rate_ok = last_pty.is_none_or(|l| now - l >= LANE_D_RATE_WINDOW_MS);
        let ok = (ready || user_perm) && e.text.chars().count() <= LANE_D_MAX_BODY_CHARS && rate_ok;
        if !ok || !claim(s, &e.message_id, &tok, now)? {
            break;
        }
        let body = if user_perm {
            e.text.clone()
        } else {
            render_row(e)
        };
        if ex.terminal.write_composer_input(&rec.4, &body).is_err() {
            release(s, &e.message_id, &tok, None)?;
            break;
        }
        complete(s, &e.message_id, &tok, "pty_input", now)?;
        (last_pty, delivered) = (Some(now), delivered + 1);
    }
    Ok(delivered)
}

/// The stored phase says an agent is parked, but a person can still write to it directly.
/// An open turn proves it is working, so a wake would start a second turn on top of it.
fn live_phase(s: &Store, rec: &Rec) -> Result<String, String> {
    if !matches!(rec.1.as_str(), "waiting" | "idle") {
        return Ok(rec.1.clone());
    }
    let open = s.latest_open_turn_id(&rec.4).map_err(|e| e.to_string())?;
    Ok(open.map_or_else(|| rec.1.clone(), |_| "running".to_string()))
}

fn pump_managed(s: &Store, ex: &SwarmExecutors, rec: &Rec, now: i64) -> Result<u32, String> {
    let cap = mid_turn_capability(&rec.3);
    let (mut delivered, mut phase, mut force_in_band) = (0u32, live_phase(s, rec)?, false);
    let parked = matches!(phase.as_str(), "waiting" | "idle");
    let mut rows = if parked {
        undelivered_wake_messages(&*s.lock_connection()?, &rec.0, 200)?
    } else {
        undelivered(s, &rec.0)?
    };
    delivered += settled::receipt(s, rec, &mut rows, now)?;
    if parked {
        if let Some(woken) = wake::parked(s, ex, rec, &rows, now)? {
            return Ok(delivered + woken);
        }
    }
    let wake = |mid: &str, tok: &str, p: &str| -> Result<bool, String> {
        if ex.managed.deliver_prompt(&rec.4, p, now).is_err() {
            return Ok(false);
        }
        if let Ok(c) = s.lock_connection() {
            let _ = c.execute(PHASE_SQL, (&rec.0, "running", Option::<&str>::None, now));
        }
        complete(s, mid, tok, "wake", now).map(|()| true)
    };
    for (e, int_ms) in &rows {
        let mid = &e.message_id;
        let tok = format!("claim-{mid}-{now}");
        if !claim(s, mid, &tok, now)? {
            break;
        }
        let rendered = render_row(e);
        if e.kind == MessageKind::Directive && (e.interrupt || int_ms.is_some()) {
            let first = begin_or_recover_interrupt(s, mid, now)?;
            if first && ex.managed.stop_session(&rec.4, true).is_err() {
                release(s, mid, &tok, None)?;
                break;
            }
            if first {
                if let Ok(c) = s.lock_connection() {
                    let _ = c.execute(PHASE_SQL, (&rec.0, "idle", Some("interrupted"), now));
                }
            }
            let note = format!("{rendered}\n[system: {INTERRUPT_UNCERTAIN_NOTE}]");
            let p = if first { &rendered } else { &note };
            if !ex.managed.is_turn_quiescent(&rec.4).unwrap_or(false) || !wake(mid, &tok, p)? {
                release(s, mid, &tok, None)?;
                break;
            }
            (phase, delivered) = ("running".into(), delivered + 1);
            continue;
        }
        if phase == "waiting" || phase == "idle" {
            if matches!(e.kind, MessageKind::Hint | MessageKind::Status) {
                release(s, mid, &tok, None)?;
            } else if wake(mid, &tok, &rendered)? {
                delivered += 1;
                phase = "running".into();
            } else {
                release(s, mid, &tok, None)?;
                break;
            }
            continue;
        }
        let steer_ok = !force_in_band
            && match e.kind {
                MessageKind::Status => false,
                MessageKind::Hint => cap == MidTurnCapability::Boundary,
                _ => matches!(cap, MidTurnCapability::Steer | MidTurnCapability::Boundary),
            };
        if steer_ok {
            let Some(tid) = s.latest_open_turn_id(&rec.4).map_err(|e| e.to_string())? else {
                release(s, mid, &tok, Some("in_band"))?;
                force_in_band = true;
                continue;
            };
            let req = InjectMessageRequest {
                conversation_id: rec.4.clone(),
                text: rendered,
                expected_turn_id: Some(tid),
                interrupt: false,
            };
            if matches!(
                ex.managed.inject_message(&req, now),
                Ok(InjectOutcome::Delivered)
            ) {
                complete(s, mid, &tok, "steer", now)?;
                delivered += 1;
                continue;
            }
        }
        release(s, mid, &tok, Some("in_band"))?;
        force_in_band = true;
    }
    Ok(delivered)
}

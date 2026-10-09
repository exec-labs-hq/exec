//! File revision history plus runtime confirmation and blocked-attempt audit.

use chrono::Utc;
use rusqlite::{params, Connection};
use uuid::Uuid;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{Actor, ActorKind, EventAction, MemoryEvent, Via};

fn internal(e: rusqlite::Error) -> MemoryProtocolError {
    MemoryProtocolError::Internal(e.to_string())
}

pub fn via_str(via: Via) -> &'static str {
    match via {
        Via::Mcp => "mcp",
        Via::Ui => "ui",
        Via::ScanReview => "scan_review",
    }
}

fn parse_via(text: &str) -> Option<Via> {
    Some(match text {
        "mcp" => Via::Mcp,
        "ui" => Via::Ui,
        "scan_review" => Via::ScanReview,
        _ => return None,
    })
}

/// Append one event. Call it inside the same transaction as the change it records.
pub fn insert_event(
    conn: &Connection,
    memory_id: &str,
    action: EventAction,
    actor: &Actor,
    via: Via,
    detail: Option<&serde_json::Value>,
) -> Result<(), MemoryProtocolError> {
    insert_audit(
        conn,
        memory_id,
        &format!("audit_{}", Uuid::new_v4()),
        action,
        actor,
        via,
        detail,
    )
}

pub fn insert_audit(
    conn: &Connection,
    memory_id: &str,
    operation_id: &str,
    action: EventAction,
    actor: &Actor,
    via: Via,
    detail: Option<&serde_json::Value>,
) -> Result<(), MemoryProtocolError> {
    let kind = match actor.kind {
        ActorKind::Agent => "agent",
        ActorKind::User => "user",
    };
    conn.execute(
        "INSERT INTO memory_audit_events (id, memory_id, operation_id, action, actor_kind, actor_harness_id, via, detail_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            format!("evt_{}", Uuid::new_v4()),
            memory_id,
            operation_id,
            action.as_str(),
            kind,
            actor.harness_id,
            via_str(via),
            detail.map(|d| d.to_string()),
            Utc::now().timestamp(),
        ],
    )
    .map_err(internal)?;
    Ok(())
}

/// Newest first, at most `limit`.
pub fn list_events(
    conn: &Connection,
    memory_id: &str,
    limit: usize,
) -> Result<Vec<MemoryEvent>, MemoryProtocolError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, action, actor_kind, actor_harness_id, via, detail_json, created_at
             FROM memory_audit_events WHERE memory_id = ?1
             ORDER BY created_at DESC, rowid DESC LIMIT ?2",
        )
        .map_err(internal)?;
    let rows = stmt
        .query_map(params![memory_id, limit as i64], |row| {
            let action: String = row.get(1)?;
            let kind: String = row.get(2)?;
            let via: String = row.get(4)?;
            let detail: Option<String> = row.get(5)?;
            Ok((
                row.get::<_, String>(0)?,
                action,
                kind,
                row.get::<_, Option<String>>(3)?,
                via,
                detail,
                row.get::<_, i64>(6)?,
            ))
        })
        .map_err(internal)?;
    let mut events = Vec::new();
    for row in rows {
        let (id, action, kind, harness, via, detail, created_at) = row.map_err(internal)?;
        let (Some(action), Some(via)) = (EventAction::parse(&action), parse_via(&via)) else {
            return Err(MemoryProtocolError::Internal("unknown memory event".into()));
        };
        events.push(MemoryEvent {
            id,
            action,
            actor: Actor {
                kind: if kind == "agent" {
                    ActorKind::Agent
                } else {
                    ActorKind::User
                },
                harness_id: harness,
            },
            via,
            detail: detail.and_then(|d| serde_json::from_str(&d).ok()),
            created_at,
        });
    }
    if let Ok(memory) = super::queries_memory::get_any(conn, memory_id) {
        if let Some(reference) = memory.read_ref {
            let (_, _, read) = super::note_access::pinned(conn, &reference)?;
            events.extend(read.note.events());
        }
    }
    events.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.id.cmp(&a.id))
    });
    events.truncate(limit);
    Ok(events)
}

/// Number of blocked re-add attempts recorded against a memory.
pub fn count_blocked_attempts(
    conn: &Connection,
    memory_id: &str,
) -> Result<u32, MemoryProtocolError> {
    conn.query_row(
        "SELECT COUNT(*) FROM memory_audit_events WHERE memory_id = ?1 AND action = 'blocked_attempt'",
        params![memory_id],
        |r| r.get::<_, i64>(0),
    )
    .map(|n| n as u32)
    .map_err(internal)
}

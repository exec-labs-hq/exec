//! Messages as the envelopes an agent reads: the stored row plus who the sender is.

use std::collections::BTreeMap;

use rusqlite::{params, Connection};

use super::message_rows::MessageRow;
use crate::orchestration::envelope::{Envelope, From};
use crate::orchestration::message::SenderKind;
use crate::store::db_error;

/// `role_name` and `title` of each sending worker, by worker id.
fn labels(
    connection: &Connection,
    rows: &[MessageRow],
) -> Result<BTreeMap<String, (String, String)>, String> {
    let mut found = BTreeMap::new();
    let mut statement = connection
        .prepare("SELECT role_name, title FROM orchestration_workers WHERE id = ?1")
        .map_err(db_error)?;
    for id in rows.iter().filter_map(|r| r.from_worker_id.as_deref()) {
        if found.contains_key(id) {
            continue;
        }
        if let Ok(pair) = statement.query_row(params![id], |r| Ok((r.get(0)?, r.get(1)?))) {
            found.insert(id.to_string(), pair);
        }
    }
    Ok(found)
}

/// Each row as an envelope, with its sender's role and title read from the ledger.
pub fn envelopes(connection: &Connection, rows: &[MessageRow]) -> Result<Vec<Envelope>, String> {
    let labels = labels(connection, rows)?;
    Ok(rows
        .iter()
        .map(|row| {
            let label = row.from_worker_id.as_ref().and_then(|id| labels.get(id));
            Envelope {
                id: row.message_id.clone(),
                seq: row.run_seq,
                from: From {
                    kind: row.from_kind,
                    path: (row.from_kind == SenderKind::Agent).then(|| row.from_path.clone()),
                    role: label.map(|(role, _)| role.clone()),
                    title: label.map(|(_, title)| title.clone()),
                },
                to_path: row.to_path.clone(),
                relation: row.relation,
                kind: row.kind,
                authority: row.authority,
                re_message_id: row.re_message_id.clone(),
                interrupt: row.interrupt,
                text: row.text.clone(),
                artifacts: serde_json::from_str(&row.artifacts_json).unwrap_or_default(),
                outcome: row.outcome,
                result_source: row.result_source,
                event: row.event,
                metrics: row
                    .metrics_json
                    .as_deref()
                    .and_then(|text| serde_json::from_str(text).ok()),
                created_at_ms: row.created_at_ms,
            }
        })
        .collect())
}

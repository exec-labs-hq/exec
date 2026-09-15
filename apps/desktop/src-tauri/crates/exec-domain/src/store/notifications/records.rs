use super::NotificationRecord;

pub fn read_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<NotificationRecord> {
    Ok(NotificationRecord {
        id: row.get(0)?,
        shape: row.get(1)?,
        source: row.get(2)?,
        kind: row.get(3)?,
        severity: row.get(4)?,
        subject_kind: row.get(5)?,
        subject_id: row.get(6)?,
        group_key: row.get(7)?,
        project_id: row.get(8)?,
        reason_code: row.get(9)?,
        params: row.get(10)?,
        item_count: row.get(11)?,
        occurred_at_ms: row.get(12)?,
        resolved_at_ms: row.get(13)?,
        read_at_ms: row.get(14)?,
    })
}

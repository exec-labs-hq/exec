use super::*;
use unicode_normalization::UnicodeNormalization;

pub(in super::super) fn list(db: &Connection, owner: &str, query: Query) -> rusqlite::Result<Page> {
    let snapshot = db.unchecked_transaction()?;
    list_snapshot(&snapshot, owner, query)
}

pub(super) fn list_snapshot(
    connection: &Connection,
    owner: &str,
    query: Query,
) -> rusqlite::Result<Page> {
    let search = normalize(query.search.as_deref().unwrap_or_default().trim());
    let (time, id) = query.cursor.as_ref().map_or((i64::MAX, ""), |cursor| {
        (cursor.created_at, cursor.id.as_str())
    });
    let mut statement = connection.prepare_cached(
        "SELECT id, kind, text, created_at, app_name FROM takes
         WHERE owner = ?1 AND (created_at, id) < (?2, ?3) AND created_at >= ?4
           AND (?5 IS NULL OR kind = ?5) AND (?6 IS NULL OR app_name = ?6)
         ORDER BY created_at DESC, id DESC",
    )?;
    let mut rows = statement.query(params![
        owner,
        time,
        id,
        query.since.unwrap_or(0),
        query.kind.map(Kind::as_str),
        query.app_name,
    ])?;
    let mut entries = Vec::with_capacity(PAGE_SIZE + 1);
    while let Some(row) = rows.next()? {
        let text: String = row.get(2)?;
        if search.is_empty() || normalize(&text).contains(&search) {
            entries.push(Entry {
                id: row.get(0)?,
                kind: match row.get::<_, String>(1)?.as_str() {
                    "voice" => Kind::Voice,
                    "dictation" => Kind::Dictation,
                    _ => return Err(rusqlite::Error::InvalidQuery),
                },
                text,
                created_at: row.get(3)?,
                app_name: row.get(4)?,
            });
            if entries.len() > PAGE_SIZE {
                break;
            }
        }
    }
    let next_cursor = if entries.len() > PAGE_SIZE {
        entries.pop();
        entries.last().map(|entry| Cursor {
            created_at: entry.created_at,
            id: entry.id.clone(),
        })
    } else {
        None
    };
    let apps = if query.cursor.is_none() {
        let mut statement = connection.prepare_cached(
            "SELECT DISTINCT app_name FROM takes
             WHERE owner = ?1 AND app_name IS NOT NULL ORDER BY app_name COLLATE NOCASE, app_name",
        )?;
        let apps = statement
            .query_map([owner], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Some(apps)
    } else {
        None
    };
    Ok(Page {
        entries,
        next_cursor,
        apps,
        enabled: enabled(connection, owner)?,
    })
}

fn normalize(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    // Keep search literal and match canonically equivalent accents.
    text.nfc()
        .collect::<String>()
        .to_lowercase()
        .nfc()
        .collect()
}

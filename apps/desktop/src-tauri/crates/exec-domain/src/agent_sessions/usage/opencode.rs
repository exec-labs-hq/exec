//! Internal component of the usage projection.

use super::super::providers::opencode;
use super::*;

/// Assistant messages live in `message` (older OpenCode) and `session_message`
/// (newer OpenCode). A migrated store holds the same message in both, so rows
/// are de-duplicated by message id after reading.
///
/// `data` is only parsed when it is valid JSON, so one corrupt row can neither
/// fail the query nor hide the rows after it. Filtering to rows that carry a
/// `tokens` object happens before the limit, so non-usage rows cannot crowd
/// real usage out of a bounded scan.
fn usage_query(tables: &HashSet<String>) -> Option<String> {
    let mut sources = Vec::new();
    if tables.contains("message") {
        sources.push(
            "SELECT id, time_created, CASE WHEN json_valid(data) THEN data END AS payload \
             FROM message WHERE time_created >= ?1",
        );
    }
    if tables.contains("session_message") {
        sources.push(
            "SELECT id, time_created, CASE WHEN json_valid(data) THEN data END AS payload \
             FROM session_message WHERE time_created >= ?1 AND type = 'assistant'",
        );
    }
    if sources.is_empty() {
        return None;
    }
    Some(format!(
        "WITH assistant AS ({}) \
         SELECT id, \
           COALESCE(json_extract(payload, '$.time.created'), time_created), \
           CASE WHEN length(CAST(COALESCE(json_extract(payload, '$.modelID'), json_extract(payload, '$.model.id')) AS BLOB)) <= ?3 \
                THEN COALESCE(json_extract(payload, '$.modelID'), json_extract(payload, '$.model.id')) END, \
           json_extract(payload, '$.tokens.input'), \
           json_extract(payload, '$.tokens.output'), \
           json_extract(payload, '$.tokens.reasoning'), \
           json_extract(payload, '$.tokens.cache.read'), \
           json_extract(payload, '$.tokens.cache.write'), \
           json_extract(payload, '$.cost') \
         FROM assistant WHERE json_type(payload, '$.tokens') = 'object' \
         ORDER BY time_created DESC LIMIT ?2",
        sources.join(" UNION ALL ")
    ))
}

fn existing_tables(connection: &Connection) -> rusqlite::Result<HashSet<String>> {
    let mut statement =
        connection.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?;
    let names = statement.query_map([], |row| row.get::<_, String>(0))?;
    names.collect()
}

fn failed(error: &Error, otherwise: UsageSourceStatus) -> ProviderScan {
    ProviderScan {
        status: if sqlite_query_was_interrupted(error) {
            UsageSourceStatus::Limited
        } else {
            otherwise
        },
        ..ProviderScan::default()
    }
}

pub fn scan_opencode(home: &Path, cutoff_timestamp: i64) -> ProviderScan {
    let path = opencode::db_path(home);
    let deadline = Instant::now() + PROVIDER_DEADLINE;
    let status = |status| ProviderScan {
        status,
        ..ProviderScan::default()
    };
    match fs::metadata(&path) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => return status(UsageSourceStatus::Partial),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return status(UsageSourceStatus::Absent)
        }
        Err(_) => return status(UsageSourceStatus::Unavailable),
    }
    let Ok(connection) = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
    else {
        return status(UsageSourceStatus::Unavailable);
    };
    if connection.busy_timeout(Duration::from_millis(500)).is_err() {
        return status(UsageSourceStatus::Unavailable);
    }
    // Lock waits and query execution are separate failure modes. The database
    // deadline must govern both, otherwise a pathological sort can hold the
    // refresh worker past the product's finite-scan contract.
    connection.progress_handler(10_000, Some(move || Instant::now() >= deadline));
    let tables = match existing_tables(&connection) {
        Ok(tables) => tables,
        Err(error) => return failed(&error, UsageSourceStatus::Unavailable),
    };
    let Some(query) = usage_query(&tables) else {
        return status(UsageSourceStatus::Unavailable);
    };
    let mut statement = match connection.prepare(&query) {
        Ok(statement) => statement,
        Err(error) => return failed(&error, UsageSourceStatus::Unavailable),
    };
    let rows = match statement.query_map(
        params![
            cutoff_timestamp.saturating_mul(1_000),
            MAX_FILES_PER_PROVIDER as i64 + 1,
            MAX_MODEL_IDENTIFIER_BYTES as i64,
        ],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<i64>>(3)?,
                row.get::<_, Option<i64>>(4)?,
                row.get::<_, Option<i64>>(5)?,
                row.get::<_, Option<i64>>(6)?,
                row.get::<_, Option<i64>>(7)?,
                row.get::<_, Option<f64>>(8)?,
            ))
        },
    ) {
        Ok(rows) => rows,
        Err(error) => return failed(&error, UsageSourceStatus::Unavailable),
    };

    let mut file = FileUsage::default();
    let mut scan = ProviderScan::default();
    let mut seen = HashSet::new();
    for (index, row) in rows.enumerate() {
        if Instant::now() >= deadline || index >= MAX_FILES_PER_PROVIDER {
            scan.status = UsageSourceStatus::Limited;
            break;
        }
        let (id, created_ms, model, input, output, reasoning, cache_read, cache_write, cost) =
            match row {
                Ok(row) => row,
                Err(error) if sqlite_query_was_interrupted(&error) => {
                    scan.status = UsageSourceStatus::Limited;
                    break;
                }
                Err(_) => {
                    scan.status = UsageSourceStatus::Partial;
                    continue;
                }
            };
        if !seen.insert(id) {
            continue;
        }
        let timestamp = created_ms.div_euclid(1_000);
        if !has_usable_usage_timestamp(timestamp) {
            scan.status = UsageSourceStatus::Partial;
            continue;
        }
        let count = |value: Option<i64>| value.unwrap_or(0).max(0) as u64;
        // OpenCode reports reasoning beside output, not inside it. Fold it into
        // output so every harness shares the "reasoning is a subset" rule.
        let output = count(output).saturating_add(count(reasoning));
        row_model(&mut file, model.as_deref());
        file.record(
            timestamp,
            cutoff_timestamp,
            ParsedUsage::input_excludes_cache(
                count(input),
                output,
                count(cache_read),
                count(cache_write),
                count(reasoning),
                cost_microusd(cost),
            ),
        );
    }
    scan.files.push(file);
    scan
}

pub fn sqlite_query_was_interrupted(error: &Error) -> bool {
    matches!(
        error,
        Error::SqliteFailure(sqlite, _) if sqlite.code == ErrorCode::OperationInterrupted
    )
}

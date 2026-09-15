//! Internal component of the usage projection.

use super::super::providers::opencode;
use super::*;

pub fn scan_opencode(home: &Path, cutoff_timestamp: i64) -> ProviderScan {
    let path = opencode::db_path(home);
    let deadline = Instant::now() + PROVIDER_DEADLINE;
    match fs::metadata(&path) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => {
            return ProviderScan {
                status: UsageSourceStatus::Partial,
                ..ProviderScan::default()
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return ProviderScan {
                status: UsageSourceStatus::Absent,
                ..ProviderScan::default()
            }
        }
        Err(_) => {
            return ProviderScan {
                status: UsageSourceStatus::Unavailable,
                ..ProviderScan::default()
            }
        }
    }
    if File::open(&path).is_err() {
        return ProviderScan {
            status: UsageSourceStatus::Unavailable,
            ..ProviderScan::default()
        };
    }
    if Instant::now() >= deadline {
        return ProviderScan {
            status: UsageSourceStatus::Limited,
            ..ProviderScan::default()
        };
    }
    let connection = match Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY) {
        Ok(connection) => connection,
        Err(_) => {
            return ProviderScan {
                status: UsageSourceStatus::Unavailable,
                ..ProviderScan::default()
            }
        }
    };
    if connection.busy_timeout(Duration::from_millis(500)).is_err() {
        return ProviderScan {
            status: UsageSourceStatus::Unavailable,
            ..ProviderScan::default()
        };
    }
    // Lock waits and query execution are separate failure modes. The database
    // deadline must govern both, otherwise a pathological sort can hold the
    // refresh worker past the product's finite-scan contract.
    connection.progress_handler(10_000, Some(move || Instant::now() >= deadline));
    let mut statement = match connection.prepare(
        "SELECT directory, session_id, time_created, data FROM ( \
           SELECT CASE WHEN length(s.directory) BETWEEN 1 AND ?1 THEN s.directory END AS directory, \
                  CASE WHEN length(p.session_id) BETWEEN 1 AND ?2 THEN p.session_id END AS session_id, \
                  p.time_created AS time_created, \
                  CASE WHEN length(p.data) <= ?3 THEN p.data END AS data \
           FROM part AS p JOIN session AS s ON s.id=p.session_id \
           ORDER BY p.time_created DESC LIMIT ?4 \
         ) ORDER BY time_created ASC",
    ) {
        Ok(statement) => statement,
        Err(error) => {
            return ProviderScan {
                status: if sqlite_query_was_interrupted(&error) {
                    UsageSourceStatus::Limited
                } else {
                    UsageSourceStatus::Unavailable
                },
                ..ProviderScan::default()
            }
        }
    };
    let rows = match statement.query_map(
        params![
            MAX_DATABASE_DIRECTORY_BYTES as i64,
            MAX_DATABASE_SESSION_ID_BYTES as i64,
            MAX_DATABASE_PART_BYTES as i64,
            MAX_FILES_PER_PROVIDER as i64 + 1
        ],
        |row| {
            Ok((
                row.get::<_, Option<String>>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        },
    ) {
        Ok(rows) => rows,
        Err(error) => {
            return ProviderScan {
                status: if sqlite_query_was_interrupted(&error) {
                    UsageSourceStatus::Limited
                } else {
                    UsageSourceStatus::Unavailable
                },
                ..ProviderScan::default()
            }
        }
    };

    let mut sessions: HashMap<String, FileUsage> = HashMap::new();
    let mut next_source_key = 0u64;
    let mut scan = ProviderScan {
        status: UsageSourceStatus::Available,
        ..ProviderScan::default()
    };
    for (index, row) in rows.enumerate() {
        if Instant::now() >= deadline {
            scan.status = UsageSourceStatus::Limited;
            break;
        }
        if index >= MAX_FILES_PER_PROVIDER {
            scan.status = UsageSourceStatus::Limited;
            break;
        }
        let (directory, session_id, created_ms, data) = match row {
            Ok((Some(directory), Some(session_id), Some(created_ms), Some(data))) => {
                (directory, session_id, created_ms, data)
            }
            Ok(_) => {
                scan.status = UsageSourceStatus::Partial;
                continue;
            }
            Err(error) if sqlite_query_was_interrupted(&error) => {
                scan.status = UsageSourceStatus::Limited;
                break;
            }
            Err(_) => {
                scan.status = UsageSourceStatus::Partial;
                continue;
            }
        };
        let Some(session_id) = opencode::validated_session_id(&session_id) else {
            scan.status = UsageSourceStatus::Partial;
            continue;
        };
        let directory = PathBuf::from(directory);
        if !directory.is_absolute() {
            scan.status = UsageSourceStatus::Partial;
            continue;
        }
        let Ok(part) = serde_json::from_str::<Value>(&data) else {
            scan.status = UsageSourceStatus::Partial;
            continue;
        };
        let Some(tokens) = part.get("tokens") else {
            continue;
        };
        let timestamp = created_ms.div_euclid(1_000);
        if !has_usable_usage_timestamp(timestamp) {
            scan.status = UsageSourceStatus::Partial;
            continue;
        }
        if timestamp < cutoff_timestamp {
            continue;
        }
        let input = number(tokens, "input");
        let output = number(tokens, "output");
        let cache_read = tokens
            .get("cache")
            .map(|cache| number(cache, "read"))
            .unwrap_or(0);
        let cache_write = tokens
            .get("cache")
            .map(|cache| number(cache, "write"))
            .unwrap_or(0);
        let cost = cost_microusd(part.get("cost"));
        let parsed = ParsedUsage::from_fields(
            input,
            output,
            cache_read,
            cache_write,
            number(tokens, "reasoning"),
            number_optional(tokens, "total"),
            cost,
        );
        let key = session_id.to_string();
        if !sessions.contains_key(&key) {
            next_source_key = next_source_key.saturating_add(1);
            sessions.insert(
                key.clone(),
                FileUsage {
                    source_key: next_source_key,
                    recorded_cwd: Some(directory),
                    ..FileUsage::default()
                },
            );
        }
        let Some(file) = sessions.get_mut(&key) else {
            continue;
        };
        record_model(
            file,
            part.get("model")
                .or_else(|| part.get("modelID"))
                .and_then(Value::as_str),
        );
        file.record(timestamp, cutoff_timestamp, parsed);
    }
    scan.records_read = sessions.values().map(FileUsage::observed_events).sum();
    scan.files = sessions.into_values().collect();
    scan
}

pub fn sqlite_query_was_interrupted(error: &Error) -> bool {
    matches!(
        error,
        Error::SqliteFailure(sqlite, _) if sqlite.code == ErrorCode::OperationInterrupted
    )
}

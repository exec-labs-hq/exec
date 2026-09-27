//! Internal component of the usage projection.

use super::super::providers::opencode;
use super::opencode_sql::PROJECTION_QUERY;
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
    let mut statement = match connection.prepare(PROJECTION_QUERY) {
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
            MAX_MODEL_IDENTIFIER_BYTES as i64,
            cutoff_timestamp.saturating_mul(1_000),
            MAX_FILES_PER_PROVIDER as i64 + 1,
        ],
        |row| {
            Ok((
                row.get::<_, Option<String>>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, Option<i64>>(7)?,
                row.get::<_, Option<i64>>(8)?,
                row.get::<_, Option<i64>>(9)?,
                row.get::<_, Option<i64>>(10)?,
                row.get::<_, Option<i64>>(11)?,
                row.get::<_, Option<i64>>(12)?,
                row.get::<_, Option<f64>>(13)?,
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
        let (
            directory,
            session_id,
            created_ms,
            data_valid,
            usage_shape,
            projection_valid,
            model,
            input,
            output,
            cache_read,
            cache_write,
            reasoning,
            total,
            cost,
        ) = match row {
            Ok((
                Some(directory),
                Some(session_id),
                Some(created_ms),
                data_valid,
                usage_shape,
                projection_valid,
                model,
                input,
                output,
                cache_read,
                cache_write,
                reasoning,
                total,
                cost,
            )) => (
                directory,
                session_id,
                created_ms,
                data_valid,
                usage_shape,
                projection_valid,
                model,
                input,
                output,
                cache_read,
                cache_write,
                reasoning,
                total,
                cost,
            ),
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
        if data_valid == 0 {
            scan.status = UsageSourceStatus::Partial;
            continue;
        }
        if usage_shape == 0 {
            continue;
        }
        if usage_shape != 1 {
            scan.status = UsageSourceStatus::Partial;
            continue;
        }
        if projection_valid == 0 {
            scan.status = UsageSourceStatus::Partial;
            continue;
        }
        let timestamp = created_ms.div_euclid(1_000);
        if !has_usable_usage_timestamp(timestamp) {
            scan.status = UsageSourceStatus::Partial;
            continue;
        }
        if timestamp < cutoff_timestamp {
            continue;
        }
        if cost.is_some() && cost_microusd(cost).is_none() {
            scan.status = UsageSourceStatus::Partial;
            continue;
        }
        let cost = cost_microusd(cost);
        let parsed = ParsedUsage::from_fields(
            input.unwrap_or(0).max(0) as u64,
            output.unwrap_or(0).max(0) as u64,
            cache_read.unwrap_or(0).max(0) as u64,
            cache_write.unwrap_or(0).max(0) as u64,
            reasoning.unwrap_or(0).max(0) as u64,
            total.and_then(|value| u64::try_from(value).ok()),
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
        record_model(file, model.as_deref());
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

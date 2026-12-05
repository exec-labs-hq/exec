//! Internal component of the usage projection for GitHub Copilot CLI.

use super::*;

pub fn scan_copilot(home: &Path, cutoff_timestamp: i64) -> ProviderScan {
    let path = home.join(".copilot/session-store.db");
    let deadline = Instant::now() + PROVIDER_DEADLINE;
    match fs::metadata(&path) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => {
            return ProviderScan {
                status: UsageSourceStatus::Partial,
                ..ProviderScan::default()
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return ProviderScan {
                status: UsageSourceStatus::Absent,
                ..ProviderScan::default()
            };
        }
        Err(_) => {
            return ProviderScan {
                status: UsageSourceStatus::Unavailable,
                ..ProviderScan::default()
            };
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
    let mut connection = match Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
    {
        Ok(connection) => connection,
        Err(_) => {
            return ProviderScan {
                status: UsageSourceStatus::Unavailable,
                ..ProviderScan::default()
            }
        }
    };
    if connection.busy_timeout(Duration::from_millis(500)).is_err()
        || connection
            .progress_handler(10_000, Some(move || Instant::now() >= deadline))
            .is_err()
    {
        return ProviderScan {
            status: UsageSourceStatus::Unavailable,
            ..ProviderScan::default()
        };
    }

    let cutoff_iso = DateTime::<Utc>::from_timestamp(cutoff_timestamp, 0)
        .map(|dt| dt.format("%Y-%m-%dT%H:%M:%SZ").to_string())
        .unwrap_or_else(|| "1970-01-01T00:00:00Z".to_string());

    let mut statement = match connection.prepare(
        "SELECT \
           CASE WHEN length(CAST(model AS BLOB)) BETWEEN 1 AND ?1 THEN model END AS model, \
           input_tokens, \
           output_tokens, \
           cache_read_tokens, \
           cache_write_tokens, \
           reasoning_tokens, \
           CASE WHEN length(CAST(created_at AS BLOB)) BETWEEN 1 AND ?2 THEN created_at END AS created_at \
         FROM assistant_usage_events \
         WHERE (created_at IS NULL OR strftime('%s', created_at) IS NULL OR \
                created_at >= ?4 OR CAST(strftime('%s', created_at) AS INTEGER) >= ?5) \
         ORDER BY created_at DESC \
         LIMIT ?3",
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
            MAX_MODEL_IDENTIFIER_BYTES as i64,
            MAX_DATABASE_TIMESTAMP_BYTES as i64,
            MAX_FILES_PER_PROVIDER as i64 + 1,
            cutoff_iso,
            cutoff_timestamp
        ],
        |row| {
            Ok((
                row.get::<_, Option<String>>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, Option<i64>>(3)?,
                row.get::<_, Option<i64>>(4)?,
                row.get::<_, Option<i64>>(5)?,
                row.get::<_, Option<String>>(6)?,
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

    let mut file = FileUsage::default();
    let mut scan = ProviderScan {
        status: UsageSourceStatus::Available,
        ..ProviderScan::default()
    };
    let mut incomplete = false;

    for (index, row) in rows.enumerate() {
        if Instant::now() >= deadline || index >= MAX_FILES_PER_PROVIDER {
            scan.status = UsageSourceStatus::Limited;
            break;
        }
        let (model, input, output, cache_read, cache_write, reasoning, created_at) = match row {
            Ok(row) => row,
            Err(error) if sqlite_query_was_interrupted(&error) => {
                scan.status = UsageSourceStatus::Limited;
                break;
            }
            Err(_) => {
                incomplete = true;
                continue;
            }
        };
        let Some(timestamp) = created_at
            .as_deref()
            .and_then(|created_at| DateTime::parse_from_rfc3339(created_at).ok())
            .map(|created_at| created_at.timestamp())
            .filter(|timestamp| has_usable_usage_timestamp(*timestamp))
        else {
            incomplete = true;
            continue;
        };
        let count = |value: Option<i64>| value.unwrap_or(0).max(0) as u64;
        row_model(&mut file, model.as_deref());
        file.record(
            timestamp,
            cutoff_timestamp,
            ParsedUsage::input_excludes_cache(
                count(input),
                count(output),
                count(cache_read),
                count(cache_write),
                count(reasoning),
                None,
            ),
        );
    }

    if scan.status == UsageSourceStatus::Available && incomplete {
        scan.status = UsageSourceStatus::Partial;
    }
    scan.files.push(file);
    scan
}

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
    connection.progress_handler(10_000, Some(move || Instant::now() >= deadline));

    let cutoff_iso = DateTime::<Utc>::from_timestamp(cutoff_timestamp, 0)
        .map(|dt| dt.format("%Y-%m-%dT%H:%M:%SZ").to_string())
        .unwrap_or_else(|| "1970-01-01T00:00:00Z".to_string());

    let mut statement = match connection.prepare(
        "SELECT \
           CASE WHEN length(CAST(s.cwd AS BLOB)) BETWEEN 1 AND ?1 THEN s.cwd END AS cwd, \
           CASE WHEN length(CAST(e.session_id AS BLOB)) BETWEEN 1 AND ?2 THEN e.session_id END AS session_id, \
           CASE WHEN length(CAST(e.model AS BLOB)) BETWEEN 1 AND ?3 THEN e.model END AS model, \
           e.input_tokens, \
           e.output_tokens, \
           e.cache_read_tokens, \
           e.cache_write_tokens, \
           e.reasoning_tokens, \
           CASE WHEN length(CAST(e.created_at AS BLOB)) BETWEEN 1 AND ?4 THEN e.created_at END AS created_at \
         FROM assistant_usage_events AS e \
         LEFT JOIN sessions AS s ON s.id = e.session_id \
         WHERE (e.created_at IS NULL OR strftime('%s', e.created_at) IS NULL OR \
                e.created_at >= ?6 OR CAST(strftime('%s', e.created_at) AS INTEGER) >= ?7) \
         ORDER BY e.created_at DESC \
         LIMIT ?5",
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
            MAX_MODEL_IDENTIFIER_BYTES as i64,
            MAX_DATABASE_TIMESTAMP_BYTES as i64,
            MAX_FILES_PER_PROVIDER as i64 + 1,
            cutoff_iso,
            cutoff_timestamp
        ],
        |row| {
            Ok((
                row.get::<_, Option<String>>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<i64>>(3)?,
                row.get::<_, Option<i64>>(4)?,
                row.get::<_, Option<i64>>(5)?,
                row.get::<_, Option<i64>>(6)?,
                row.get::<_, Option<i64>>(7)?,
                row.get::<_, Option<String>>(8)?,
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

    let mut sessions: HashMap<SessionGroupKey, FileUsage> = HashMap::new();
    let mut next_source_key = 0u64;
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
        let (directory, session_id, model, in_tok, out_tok, cr_tok, cw_tok, rs_tok, created_at) =
            match row {
                Ok((d, s, m, i, o, cr, cw, rs, ca)) => (d, s, m, i, o, cr, cw, rs, ca),
                Err(error) if sqlite_query_was_interrupted(&error) => {
                    scan.status = UsageSourceStatus::Limited;
                    break;
                }
                Err(_) => {
                    incomplete = true;
                    continue;
                }
            };

        let Some(created_at_str) = created_at else {
            incomplete = true;
            continue;
        };
        let Some(timestamp) = DateTime::parse_from_rfc3339(&created_at_str)
            .ok()
            .map(|dt| dt.timestamp())
        else {
            incomplete = true;
            continue;
        };
        if !has_usable_usage_timestamp(timestamp) {
            incomplete = true;
            continue;
        }
        if timestamp < cutoff_timestamp {
            continue;
        }

        let Some(dir_str) = directory else {
            incomplete = true;
            continue;
        };
        if dir_str.len() > MAX_DATABASE_DIRECTORY_BYTES {
            incomplete = true;
            continue;
        }
        let directory = PathBuf::from(&dir_str);
        if !directory.is_absolute() {
            incomplete = true;
            continue;
        }

        let input = in_tok.unwrap_or(0).max(0) as u64;
        let output = out_tok.unwrap_or(0).max(0) as u64;
        let cache_read = cr_tok.unwrap_or(0).max(0) as u64;
        let cache_write = cw_tok.unwrap_or(0).max(0) as u64;
        let reasoning = rs_tok.unwrap_or(0).max(0) as u64;

        let parsed = ParsedUsage::from_fields(
            input,
            output,
            cache_read,
            cache_write,
            reasoning,
            None,
            None,
        );

        let (key, is_unattributed_session) = match session_id {
            Some(ref id) if !id.is_empty() && id.len() <= MAX_DATABASE_SESSION_ID_BYTES => {
                (SessionGroupKey::Known(id.clone()), false)
            }
            _ => (SessionGroupKey::Unattributed(directory.clone()), true),
        };
        if is_unattributed_session {
            incomplete = true;
        }

        let file = sessions.entry(key).or_insert_with(|| {
            next_source_key = next_source_key.saturating_add(1);
            FileUsage {
                source_key: next_source_key,
                recorded_cwd: Some(directory),
                session_count_unknown: is_unattributed_session,
                ..FileUsage::default()
            }
        });
        record_model(file, model.as_deref());
        file.record(timestamp, cutoff_timestamp, parsed);
    }

    if scan.status == UsageSourceStatus::Available && incomplete {
        scan.status = UsageSourceStatus::Partial;
    }
    scan.records_read = sessions.values().map(FileUsage::observed_events).sum();
    scan.files = sessions.into_values().collect();
    scan
}

//! Internal component of the usage projection for Hermes agent.

use super::*;

const MAX_COST_USD: f64 = 1_000_000.0;

pub fn scan_hermes(home: &Path, cutoff_timestamp: i64) -> ProviderScan {
    let path = home.join(".hermes/state.db");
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
    connection.progress_handler(10_000, Some(move || Instant::now() >= deadline));

    let summary_has_usage = match connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sessions WHERE \
         COALESCE(input_tokens, 0) > 0 OR COALESCE(output_tokens, 0) > 0 OR \
         COALESCE(cache_read_tokens, 0) > 0 OR COALESCE(cache_write_tokens, 0) > 0 OR \
         COALESCE(reasoning_tokens, 0) > 0 OR COALESCE(actual_cost_usd, 0) > 0 OR \
         COALESCE(estimated_cost_usd, 0) > 0)",
        [],
        |row| row.get::<_, bool>(0),
    ) {
        Ok(has_usage) => has_usage,
        Err(error) => {
            return ProviderScan {
                status: if sqlite_query_was_interrupted(&error) {
                    UsageSourceStatus::Limited
                } else {
                    UsageSourceStatus::Partial
                },
                ..ProviderScan::default()
            }
        }
    };

    let query_with_model_usage = "SELECT \
        CASE WHEN length(CAST(COALESCE(s.cwd, s.git_repo_root) AS BLOB)) BETWEEN 1 AND ?1 THEN COALESCE(s.cwd, s.git_repo_root) END AS cwd, \
        CASE WHEN length(CAST(s.id AS BLOB)) BETWEEN 1 AND ?2 THEN s.id END AS session_id, \
        CASE WHEN length(CAST(m.model AS BLOB)) BETWEEN 1 AND ?3 THEN m.model END AS model, \
        m.input_tokens, m.output_tokens, m.cache_read_tokens, m.cache_write_tokens, \
        m.reasoning_tokens, \
        CASE WHEN m.actual_cost_usd > 0 THEN m.actual_cost_usd \
             WHEN m.estimated_cost_usd > 0 THEN m.estimated_cost_usd ELSE NULL END AS cost_usd, \
        m.first_seen, m.last_seen \
      FROM session_model_usage AS m LEFT JOIN sessions AS s ON s.id = m.session_id \
      WHERE (COALESCE(m.input_tokens, 0) > 0 OR COALESCE(m.output_tokens, 0) > 0 OR \
             COALESCE(m.cache_read_tokens, 0) > 0 OR COALESCE(m.cache_write_tokens, 0) > 0 OR \
             COALESCE(m.reasoning_tokens, 0) > 0 OR COALESCE(m.actual_cost_usd, 0) > 0 OR \
             COALESCE(m.estimated_cost_usd, 0) > 0) \
        AND (COALESCE(m.last_seen, m.first_seen) >= ?5 OR m.first_seen IS NULL OR m.last_seen IS NULL) \
      ORDER BY COALESCE(m.last_seen, m.first_seen) DESC LIMIT ?4";

    let mut statement = match connection.prepare(query_with_model_usage) {
        Ok(stmt) => stmt,
        Err(error) => {
            return ProviderScan {
                status: if sqlite_query_was_interrupted(&error) {
                    UsageSourceStatus::Limited
                } else {
                    // Older schemas expose only session totals, which cannot
                    // be placed accurately in a lookback window or daily chart.
                    UsageSourceStatus::Partial
                },
                ..ProviderScan::default()
            };
        }
    };

    let rows = match statement.query_map(
        params![
            MAX_DATABASE_DIRECTORY_BYTES as i64,
            MAX_DATABASE_SESSION_ID_BYTES as i64,
            MAX_MODEL_IDENTIFIER_BYTES as i64,
            MAX_FILES_PER_PROVIDER as i64 + 1,
            cutoff_timestamp as f64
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
                row.get::<_, Option<f64>>(8)?,
                row.get::<_, Option<f64>>(9)?,
                row.get::<_, Option<f64>>(10)?,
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
    // The session summary may include absolute updates that cannot be assigned
    // to a model or day from this database. Never claim those rows are complete.
    let mut incomplete = summary_has_usage;

    for (index, row) in rows.enumerate() {
        if Instant::now() >= deadline || index >= MAX_FILES_PER_PROVIDER {
            scan.status = UsageSourceStatus::Limited;
            break;
        }
        let (
            directory,
            session_id,
            model,
            in_tok,
            out_tok,
            cr_tok,
            cw_tok,
            rs_tok,
            cost_usd,
            first_seen,
            last_seen,
        ) = match row {
            Ok((d, s, m, i, o, cr, cw, rs, c, first, last)) => {
                (d, s, m, i, o, cr, cw, rs, c, first, last)
            }
            Err(error) if sqlite_query_was_interrupted(&error) => {
                scan.status = UsageSourceStatus::Limited;
                break;
            }
            Err(_) => {
                incomplete = true;
                continue;
            }
        };

        let (Some(first_seen), Some(last_seen)) = (first_seen, last_seen) else {
            incomplete = true;
            continue;
        };
        if !first_seen.is_finite() || !last_seen.is_finite() {
            incomplete = true;
            continue;
        }
        let first_timestamp = first_seen.trunc() as i64;
        let timestamp = last_seen.trunc() as i64;
        if !has_usable_usage_timestamp(first_timestamp)
            || !has_usable_usage_timestamp(timestamp)
            || first_timestamp > timestamp
        {
            incomplete = true;
            continue;
        }
        if first_timestamp < cutoff_timestamp || day(first_timestamp) != day(timestamp) {
            // Route rows are cumulative. A straddling row has no recoverable
            // per-call split, so its lifetime subtotal is deliberately omitted.
            incomplete = true;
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

        let cost_microusd = cost_usd.and_then(|val| {
            (val.is_finite() && (0.0..=MAX_COST_USD).contains(&val))
                .then(|| (val * 1_000_000.0).round() as u64)
        });

        let parsed = ParsedUsage::from_fields(
            input,
            output,
            cache_read,
            cache_write,
            reasoning,
            None,
            cost_microusd,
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

//! Internal component of the usage projection for Hermes agent.

use super::*;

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
        CASE WHEN length(CAST(model AS BLOB)) BETWEEN 1 AND ?1 THEN model END AS model, \
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, \
        reasoning_tokens, \
        CASE WHEN actual_cost_usd > 0 THEN actual_cost_usd \
             WHEN estimated_cost_usd > 0 THEN estimated_cost_usd ELSE NULL END AS cost_usd, \
        first_seen, last_seen \
      FROM session_model_usage \
      WHERE (COALESCE(input_tokens, 0) > 0 OR COALESCE(output_tokens, 0) > 0 OR \
             COALESCE(cache_read_tokens, 0) > 0 OR COALESCE(cache_write_tokens, 0) > 0 OR \
             COALESCE(reasoning_tokens, 0) > 0 OR COALESCE(actual_cost_usd, 0) > 0 OR \
             COALESCE(estimated_cost_usd, 0) > 0) \
        AND (COALESCE(last_seen, first_seen) >= ?3 OR first_seen IS NULL OR last_seen IS NULL) \
      ORDER BY COALESCE(last_seen, first_seen) DESC LIMIT ?2";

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
            MAX_MODEL_IDENTIFIER_BYTES as i64,
            MAX_FILES_PER_PROVIDER as i64 + 1,
            cutoff_timestamp as f64
        ],
        |row| {
            Ok((
                row.get::<_, Option<String>>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, Option<i64>>(3)?,
                row.get::<_, Option<i64>>(4)?,
                row.get::<_, Option<i64>>(5)?,
                row.get::<_, Option<f64>>(6)?,
                row.get::<_, Option<f64>>(7)?,
                row.get::<_, Option<f64>>(8)?,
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
    // The session summary may include absolute updates that cannot be assigned
    // to a model or day from this database. Never claim those rows are complete.
    let mut incomplete = summary_has_usage;

    for (index, row) in rows.enumerate() {
        if Instant::now() >= deadline || index >= MAX_FILES_PER_PROVIDER {
            scan.status = UsageSourceStatus::Limited;
            break;
        }
        let (
            model,
            input,
            output,
            cache_read,
            cache_write,
            reasoning,
            cost_usd,
            first_seen,
            last_seen,
        ) = match row {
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
                cost_microusd(cost_usd),
            ),
        );
    }

    if scan.status == UsageSourceStatus::Available && incomplete {
        scan.status = UsageSourceStatus::Partial;
    }
    scan.files.push(file);
    scan
}

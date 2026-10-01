//! Durable classifier-cache and budget queries.

use chrono::{Duration, Local, LocalResult, TimeZone};
use rusqlite::{params, Connection, OptionalExtension};

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::JudgeAnswers;

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

pub fn local_day() -> String {
    Local::now().format("%F").to_string()
}

/// The first representable instant of the next local day.
pub fn next_local_midnight() -> i64 {
    let now = Local::now();
    let Some(tomorrow) = now.date_naive().succ_opt() else {
        return (now + Duration::days(1)).timestamp();
    };
    for hour in 0..24 {
        let Some(time) = tomorrow.and_hms_opt(hour, 0, 0) else {
            continue;
        };
        match Local.from_local_datetime(&time) {
            LocalResult::Single(instant) | LocalResult::Ambiguous(instant, _) => {
                return instant.timestamp();
            }
            LocalResult::None => continue,
        }
    }
    (now + Duration::days(1)).timestamp()
}

pub fn cache_get(
    conn: &Connection,
    key: &str,
) -> Result<Option<JudgeAnswers>, MemoryProtocolError> {
    let answer_json: Option<String> = conn
        .query_row(
            "SELECT answer_json FROM judgments WHERE input_fingerprint = ?1",
            [key],
            |row| row.get(0),
        )
        .optional()
        .map_err(internal)?;
    answer_json
        .map(|json| serde_json::from_str(&json).map_err(internal))
        .transpose()
}

pub fn cache_put(
    conn: &Connection,
    cache_key: &str,
    rubric_id: &str,
    rubric_hash: &str,
    resolved_model: &str,
    answer: &JudgeAnswers,
) -> Result<(), MemoryProtocolError> {
    let answer_json = serde_json::to_string(answer).map_err(internal)?;
    conn.execute(
        "INSERT INTO judgments (
             input_fingerprint, rubric_id, rubric_hash, resolved_model,
             answer_json, cost_usd, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, unixepoch())
         ON CONFLICT(input_fingerprint) DO NOTHING",
        params![
            cache_key,
            rubric_id,
            rubric_hash,
            resolved_model,
            answer_json,
            answer.cost_usd,
        ],
    )
    .map_err(internal)?;
    Ok(())
}

pub fn try_reserve_call(conn: &Connection, cap: u32) -> Result<bool, MemoryProtocolError> {
    let changed = conn
        .execute(
            "INSERT INTO judge_usage(day, calls, search_calls, cost_usd)
             VALUES (?1, 1, 0, '0')
             ON CONFLICT(day) DO UPDATE SET calls = calls + 1
             WHERE calls < ?2",
            params![local_day(), i64::from(cap)],
        )
        .map_err(internal)?;
    Ok(changed == 1)
}

/// Atomically reserve a search rerank inside both the overall and search-only
/// daily budgets. A search can never consume the capacity reserved for curation.
pub fn try_reserve_search_call(
    conn: &Connection,
    overall_cap: u32,
    search_cap: u32,
) -> Result<bool, MemoryProtocolError> {
    let changed = conn
        .execute(
            "INSERT INTO judge_usage(day, calls, search_calls, cost_usd)
             VALUES (?1, 1, 1, '0')
             ON CONFLICT(day) DO UPDATE SET
                 calls = calls + 1,
                 search_calls = search_calls + 1
             WHERE calls < ?2 AND search_calls < ?3",
            params![local_day(), i64::from(overall_cap), i64::from(search_cap)],
        )
        .map_err(internal)?;
    Ok(changed == 1)
}

/// Atomically reserves one writer run before dispatching it outside SQLite.
pub fn try_reserve_writer_run(conn: &Connection, cap: u32) -> Result<bool, MemoryProtocolError> {
    let changed = conn
        .execute(
            "INSERT INTO writer_usage(day, runs) VALUES (?1, 1)
             ON CONFLICT(day) DO UPDATE SET runs = runs + 1
             WHERE runs < ?2",
            params![local_day(), i64::from(cap)],
        )
        .map_err(internal)?;
    Ok(changed == 1)
}

pub fn record_cost(conn: &Connection, cost_usd: Option<&str>) -> Result<(), MemoryProtocolError> {
    let Some(cost) = cost_usd.filter(|cost| !cost.is_empty()) else {
        return Ok(());
    };
    let existing: String = conn
        .query_row(
            "SELECT cost_usd FROM judge_usage WHERE day = ?1",
            [local_day()],
            |row| row.get(0),
        )
        .map_err(internal)?;
    let total = add_decimal(&existing, cost).ok_or_else(|| {
        MemoryProtocolError::Internal("inference gateway returned an invalid cost".into())
    })?;
    conn.execute(
        "UPDATE judge_usage SET cost_usd = ?1 WHERE day = ?2",
        params![total, local_day()],
    )
    .map_err(internal)?;
    Ok(())
}

fn add_decimal(left: &str, right: &str) -> Option<String> {
    let (left_whole, left_fraction) = split_decimal(left)?;
    let (right_whole, right_fraction) = split_decimal(right)?;
    let scale = left_fraction.len().max(right_fraction.len());
    let left = scaled(left_whole, left_fraction, scale)?;
    let right = scaled(right_whole, right_fraction, scale)?;
    let sum = left.checked_add(right)?;
    let digits = sum.to_string();
    if scale == 0 {
        return Some(digits);
    }
    let width = scale + 1;
    let padded = format!("{digits:0>width$}");
    let split = padded.len().checked_sub(scale)?;
    Some(format!("{}.{}", &padded[..split], &padded[split..]))
}

fn split_decimal(value: &str) -> Option<(&str, &str)> {
    let (whole, fraction) = value.split_once('.').unwrap_or((value, ""));
    (!whole.is_empty()
        && (!value.contains('.') || !fraction.is_empty())
        && whole.bytes().all(|byte| byte.is_ascii_digit())
        && fraction.bytes().all(|byte| byte.is_ascii_digit()))
    .then_some((whole, fraction))
}

fn scaled(whole: &str, fraction: &str, scale: usize) -> Option<i128> {
    let whole = whole.parse::<i128>().ok()?;
    let multiplier = 10_i128.checked_pow(scale as u32)?;
    let fraction = format!("{fraction:0<scale$}").parse::<i128>().ok()?;
    whole.checked_mul(multiplier)?.checked_add(fraction)
}

pub fn prune_cache(
    conn: &Connection,
    older_than_unix: i64,
    limit: usize,
) -> Result<(), MemoryProtocolError> {
    conn.execute(
        "DELETE FROM judgments WHERE input_fingerprint IN (
            SELECT input_fingerprint FROM judgments
            WHERE created_at < ?1 ORDER BY created_at ASC LIMIT ?2
        )",
        params![older_than_unix, limit as i64],
    )
    .map_err(internal)?;
    Ok(())
}

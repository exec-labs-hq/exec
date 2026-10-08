#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::path::PathBuf;

use rusqlite::{params, Connection};

use super::*;

fn temporary_home(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!("exec-usage-{label}-{}", uuid::Uuid::new_v4()))
}

fn enabled(id: &str) -> Vec<EnabledIntegration> {
    let (session_source, usage_source) = super::super::integrations::capabilities(id);
    vec![EnabledIntegration {
        id: id.to_string(),
        display_name: id.to_string(),
        session_source,
        usage_source,
    }]
}

fn report(home: &Path, id: &str) -> CodingHarnessUsageReport {
    CodingHarnessUsageService::new().report(home, enabled(id), 365)
}

/// Sum of tokens processed across every bucket.
fn processed(report: &CodingHarnessUsageReport) -> u64 {
    report
        .buckets
        .iter()
        .map(|bucket| {
            let tokens = &bucket.tokens;
            tokens.uncached_input_tokens
                + tokens.cache_read_tokens
                + tokens.cache_write_tokens
                + tokens.output_tokens
        })
        .sum()
}

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn codex_line(response_id: &str, input: u64, cached: u64, output: u64) -> String {
    format!(
        r#"{{"type":"token_usage_record","timestamp":"{}","payload":{{"response_id":"{response_id}","usage":{{"input_tokens":{input},"cached_input_tokens":{cached},"output_tokens":{output}}}}}}}"#,
        now_iso()
    )
}

#[test]
fn codex_usage_is_machine_wide_and_includes_archived_sessions_once() {
    let home = temporary_home("codex");
    let sessions = home.join(".codex/sessions/2026/10/05");
    let archived = home.join(".codex/archived_sessions");
    fs::create_dir_all(&sessions).unwrap();
    fs::create_dir_all(&archived).unwrap();
    // The cwd is never read, so a session outside any repository still counts.
    let shared = codex_line("shared", 100, 40, 10);
    fs::write(
        sessions.join("rollout-a.jsonl"),
        format!(
            "{{\"type\":\"session_meta\",\"payload\":{{\"cwd\":\"/nowhere\"}}}}\n{shared}\n{}\n",
            codex_line("only-live", 10, 0, 1)
        ),
    )
    .unwrap();
    fs::write(
        archived.join("rollout-b.jsonl"),
        format!("{shared}\n{}\n", codex_line("only-archived", 20, 0, 2)),
    )
    .unwrap();

    let report = report(&home, "codex");

    assert_eq!(report.harnesses[0].status, HarnessReadStatus::Ok);
    assert_eq!(processed(&report), (100 + 10) + (10 + 1) + (20 + 2));
    let _ = fs::remove_dir_all(home);
}

#[test]
fn a_file_untouched_since_before_the_window_is_not_read() {
    let home = temporary_home("stale");
    let sessions = home.join(".codex/sessions");
    fs::create_dir_all(&sessions).unwrap();
    let stale = sessions.join("old.jsonl");
    fs::write(&stale, format!("{}\n", codex_line("old", 5, 0, 5))).unwrap();
    let long_ago = std::time::SystemTime::now() - Duration::from_secs(40 * 86_400);
    fs::File::options()
        .write(true)
        .open(&stale)
        .unwrap()
        .set_modified(long_ago)
        .unwrap();

    let thirty_days = CodingHarnessUsageService::new().report(&home, enabled("codex"), 30);

    assert_eq!(processed(&thirty_days), 0);
    assert_eq!(thirty_days.harnesses[0].status, HarnessReadStatus::Ok);
    let _ = fs::remove_dir_all(home);
}

#[test]
fn a_harness_with_no_history_is_missing_not_empty() {
    let home = temporary_home("missing");
    fs::create_dir_all(&home).unwrap();
    for id in [
        "codex",
        "claude_code",
        "opencode",
        "copilot",
        "hermes",
        "antigravity",
    ] {
        assert_eq!(
            report(&home, id).harnesses[0].status,
            HarnessReadStatus::Missing,
            "{id}"
        );
    }
    let _ = fs::remove_dir_all(home);
}

#[test]
fn an_unreadable_history_is_failed_not_empty() {
    let home = temporary_home("corrupt");
    fs::create_dir_all(home.join(".copilot")).unwrap();
    fs::write(home.join(".copilot/session-store.db"), b"not a database").unwrap();
    assert_eq!(
        report(&home, "copilot").harnesses[0].status,
        HarnessReadStatus::Failed
    );
    let _ = fs::remove_dir_all(home);
}

#[test]
fn an_unsupported_integration_is_not_listed() {
    let home = temporary_home("unsupported");
    fs::create_dir_all(&home).unwrap();
    assert!(report(&home, "no-such-agent").harnesses.is_empty());
    let _ = fs::remove_dir_all(home);
}

#[test]
fn an_oversized_record_does_not_hide_later_valid_usage() {
    let home = temporary_home("oversized");
    let projects = home.join(".claude/projects/p");
    fs::create_dir_all(&projects).unwrap();
    let huge = "x".repeat(MAX_JSONL_RECORD_BYTES + 10);
    let good = format!(
        r#"{{"type":"assistant","requestId":"r","timestamp":"{}","message":{{"id":"m","model":"claude-opus-4-5","usage":{{"input_tokens":3,"output_tokens":4}}}}}}"#,
        now_iso()
    );
    fs::write(
        projects.join("s.jsonl"),
        format!("{{\"type\":\"user\",\"text\":\"{huge}\"}}\n{good}\n"),
    )
    .unwrap();

    let report = report(&home, "claude_code");

    assert_eq!(processed(&report), 7);
    // The skipped record could have carried Claude usage, so the read is partial.
    assert_eq!(report.harnesses[0].status, HarnessReadStatus::Partial);
    let _ = fs::remove_dir_all(home);
}

#[test]
fn command_code_reads_assistant_messages() {
    let home = temporary_home("command-code");
    let project = home.join(".commandcode/projects/p");
    fs::create_dir_all(&project).unwrap();
    fs::write(
        project.join("s.jsonl"),
        format!(
            r#"{{"type":"message","id":"m1","timestamp":"{}","message":{{"role":"assistant","model":"command-r-plus","usage":{{"input_tokens":500,"output_tokens":100,"cache_read_input_tokens":50,"cache_write_input_tokens":20,"reasoning_output_tokens":10}}}}}}"#,
            now_iso()
        ),
    )
    .unwrap();

    let report = report(&home, "command_code");

    assert_eq!(processed(&report), 670);
    assert_eq!(report.buckets[0].tokens.reasoning_tokens, 10);
    assert_eq!(report.buckets[0].model, "command-r-plus");
    let _ = fs::remove_dir_all(home);
}

#[test]
fn a_malformed_timestamp_makes_the_read_partial() {
    let home = temporary_home("bad-timestamp");
    let project = home.join(".commandcode/projects/p");
    fs::create_dir_all(&project).unwrap();
    fs::write(
        project.join("s.jsonl"),
        r#"{"type":"message","id":"m1","timestamp":"NOT-A-DATE","message":{"role":"assistant","usage":{"input_tokens":5,"output_tokens":5}}}"#,
    )
    .unwrap();
    assert_eq!(
        report(&home, "command_code").harnesses[0].status,
        HarnessReadStatus::Partial
    );
    let _ = fs::remove_dir_all(home);
}

fn opencode_database(home: &Path) -> Connection {
    let directory = home.join(".local/share/opencode");
    fs::create_dir_all(&directory).unwrap();
    Connection::open(directory.join("opencode.db")).unwrap()
}

fn assistant_message(model: &str, input: u64, output: u64, reasoning: u64) -> String {
    format!(
        r#"{{"role":"assistant","modelID":"{model}","tokens":{{"input":{input},"output":{output},"reasoning":{reasoning},"cache":{{"read":7,"write":3}}}},"cost":0}}"#
    )
}

#[test]
fn opencode_reads_messages_from_both_tables_once_with_their_model() {
    let home = temporary_home("opencode");
    let connection = opencode_database(&home);
    connection
        .execute_batch(
            "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
             CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);",
        )
        .unwrap();
    let now_ms = Utc::now().timestamp_millis();
    let both = assistant_message("nemotron", 100, 9, 22);
    connection
        .execute(
            "INSERT INTO message VALUES ('shared', 's', ?1, ?1, ?2)",
            params![now_ms, both],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO session_message VALUES ('shared', 's', 'assistant', 1, ?1, ?1, ?2)",
            params![now_ms, both],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO session_message VALUES ('newer', 's', 'assistant', 2, ?1, ?1, ?2)",
            params![now_ms, assistant_message("other", 1, 1, 0)],
        )
        .unwrap();
    // A user message, a corrupt row, and a step without tokens carry no usage.
    for (id, data) in [
        ("u", r#"{"role":"user"}"#),
        ("bad", "{not json"),
        ("t", r#"{"role":"assistant"}"#),
    ] {
        connection
            .execute(
                "INSERT INTO message VALUES (?1, 's', ?2, ?2, ?3)",
                params![id, now_ms, data],
            )
            .unwrap();
    }
    drop(connection);

    let report = report(&home, "opencode");

    // Reasoning is reported beside output, so output here is 9 + 22 = 31.
    assert_eq!(processed(&report), (100 + 31 + 7 + 3) + (1 + 1 + 7 + 3));
    let nemotron = report
        .buckets
        .iter()
        .find(|b| b.model == "nemotron")
        .unwrap();
    assert_eq!(nemotron.tokens.output_tokens, 31);
    assert_eq!(nemotron.tokens.reasoning_tokens, 22);
    let _ = fs::remove_dir_all(home);
}

#[test]
fn opencode_rows_without_usage_cannot_crowd_out_real_usage() {
    let home = temporary_home("opencode-crowd");
    let connection = opencode_database(&home);
    connection
        .execute_batch(
            "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);",
        )
        .unwrap();
    let now_ms = Utc::now().timestamp_millis();
    let transaction = connection.unchecked_transaction().unwrap();
    // One real usage row, older than more rows than a bounded scan will read.
    transaction
        .execute(
            "INSERT INTO message VALUES ('real', 's', ?1, ?1, ?2)",
            params![now_ms - 10_000, assistant_message("m", 5, 5, 0)],
        )
        .unwrap();
    for index in 0..(MAX_FILES_PER_PROVIDER as i64 + 50) {
        transaction
            .execute(
                "INSERT INTO message VALUES (?1, 's', ?2, ?2, '{\"role\":\"user\"}')",
                params![format!("noise-{index}"), now_ms - index],
            )
            .unwrap();
    }
    transaction.commit().unwrap();
    drop(connection);

    let report = report(&home, "opencode");

    assert_eq!(processed(&report), 5 + 5 + 7 + 3);
    assert_eq!(report.harnesses[0].status, HarnessReadStatus::Ok);
    let _ = fs::remove_dir_all(home);
}

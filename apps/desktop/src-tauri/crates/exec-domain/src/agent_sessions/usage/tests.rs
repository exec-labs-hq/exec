#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::*;

fn record(source: &str) -> JsonlRecordProjection {
    serde_json::from_str(source).expect("fixture parses")
}

fn bucket_tokens(file: &FileUsage) -> TokenTotals {
    let mut total = TokenTotals::default();
    for accumulator in file.buckets.values() {
        total.add(&accumulator.tokens);
    }
    total
}

#[test]
fn input_that_includes_cache_is_split_into_disjoint_parts() {
    let usage = ParsedUsage::input_includes_cache(100, 20, 60, 30, 8, None);
    assert_eq!(usage.tokens.uncached_input, 10);
    assert_eq!(usage.tokens.cache_read, 60);
    assert_eq!(usage.tokens.cache_write, 30);
    assert_eq!(usage.tokens.processed(), 120);
}

#[test]
fn input_that_excludes_cache_is_kept_as_reported() {
    let usage = ParsedUsage::input_excludes_cache(10, 20, 60, 30, 8, None);
    assert_eq!(usage.tokens.uncached_input, 10);
    assert_eq!(usage.tokens.processed(), 120);
}

#[test]
fn reasoning_is_a_subset_of_output_and_never_added_on_top() {
    let usage = ParsedUsage::input_excludes_cache(1, 5, 0, 0, 99, None);
    assert_eq!(usage.tokens.reasoning, 5);
    assert_eq!(usage.tokens.processed(), 6);
}

#[test]
fn a_recorded_zero_cost_is_not_a_reported_cost() {
    assert_eq!(
        ParsedUsage::input_excludes_cache(1, 1, 0, 0, 0, Some(0)).cost_microusd,
        None
    );
}

#[test]
fn events_outside_the_window_or_without_tokens_are_ignored() {
    let now = Utc::now().timestamp();
    let mut file = FileUsage::default();
    let usage = ParsedUsage::input_excludes_cache(10, 5, 0, 0, 0, None);
    file.record(now - 100, now, usage);
    file.record(now + 3_600, 0, usage);
    file.record(
        now,
        0,
        ParsedUsage::input_excludes_cache(0, 0, 0, 0, 0, None),
    );
    assert!(file.buckets.is_empty());
    file.record(now, 0, usage);
    assert_eq!(bucket_tokens(&file).processed(), 15);
}

#[test]
fn usage_is_bucketed_by_local_day_and_model() {
    let now = Utc::now().timestamp();
    let mut file = FileUsage::default();
    let usage = ParsedUsage::input_excludes_cache(1, 1, 0, 0, 0, None);
    row_model(&mut file, Some("model-a"));
    file.record(now, 0, usage);
    row_model(&mut file, Some("model-b"));
    file.record(now, 0, usage);
    row_model(&mut file, None);
    file.record(now, 0, usage);
    let models = file
        .buckets
        .keys()
        .map(|(_, model)| model.as_str())
        .collect::<Vec<_>>();
    assert_eq!(models, ["model-a", "model-b", "unknown"]);
}

#[test]
fn codex_counts_each_response_once_and_splits_cached_input() {
    let mut file = FileUsage::default();
    let mut seen = HashSet::new();
    let line = r#"{"type":"token_usage_record","timestamp":"2026-09-08T12:10:00Z","payload":{"response_id":"r1","usage":{"input_tokens":100,"cached_input_tokens":60,"cache_write_input_tokens":30,"output_tokens":4,"reasoning_output_tokens":1}}}"#;
    for _ in 0..2 {
        assert!(parse_codex_record(&record(line), &mut file, 0, &mut seen));
    }
    let total = bucket_tokens(&file);
    assert_eq!(total.uncached_input, 10);
    assert_eq!(total.cache_read, 60);
    assert_eq!(total.cache_write, 30);
    assert_eq!(total.output, 4);
    assert_eq!(total.reasoning, 1);
}

#[test]
fn codex_takes_the_model_from_the_turn_context_and_ignores_turn_totals() {
    let mut file = FileUsage::default();
    let mut seen = HashSet::new();
    parse_codex_record(
        &record(r#"{"type":"turn_context","payload":{"model":"gpt-5.2-codex"}}"#),
        &mut file,
        0,
        &mut seen,
    );
    parse_codex_record(
        &record(
            r#"{"type":"token_usage_record","timestamp":"2026-09-08T12:10:00Z","payload":{"response_id":"a","usage":{"input_tokens":10,"output_tokens":2},"turn_token_usage":{"input_tokens":999,"output_tokens":999}}}"#,
        ),
        &mut file,
        0,
        &mut seen,
    );
    assert_eq!(bucket_tokens(&file).processed(), 12);
    assert!(file
        .buckets
        .keys()
        .all(|(_, model)| model == "gpt-5.2-codex"));
}

#[test]
fn claude_counts_a_response_once_across_its_content_blocks_and_files() {
    let mut seen = HashSet::new();
    let line = r#"{"type":"assistant","requestId":"req_1","timestamp":"2026-09-08T12:10:00Z","message":{"id":"msg_1","model":"claude-opus-4-5","usage":{"input_tokens":3,"cache_read_input_tokens":50,"cache_creation_input_tokens":7,"output_tokens":11}}}"#;
    let mut first = FileUsage::default();
    let mut resumed = FileUsage::default();
    for _ in 0..3 {
        parse_claude_record(&record(line), &mut first, 0, &mut seen);
    }
    parse_claude_record(&record(line), &mut resumed, 0, &mut seen);
    assert_eq!(bucket_tokens(&first).processed(), 71);
    assert_eq!(bucket_tokens(&first).uncached_input, 3);
    assert!(resumed.buckets.is_empty());
}

#[test]
fn claude_records_without_ids_cannot_be_deduplicated_and_all_count() {
    let mut seen = HashSet::new();
    let mut file = FileUsage::default();
    let line = r#"{"type":"assistant","timestamp":"2026-09-08T12:10:00Z","message":{"model":"m","usage":{"input_tokens":1,"output_tokens":1}}}"#;
    parse_claude_record(&record(line), &mut file, 0, &mut seen);
    parse_claude_record(&record(line), &mut file, 0, &mut seen);
    assert_eq!(bucket_tokens(&file).processed(), 4);
}

#[test]
fn pi_counts_entries_copied_into_a_forked_session_once() {
    let mut seen = HashSet::new();
    let line = r#"{"type":"message","id":"74e68dc4","timestamp":"2026-09-08T12:10:00Z","message":{"role":"assistant","model":"claude-opus-4-5","usage":{"input":4,"output":110,"cacheRead":0,"cacheWrite":20,"reasoning":12,"cost":{"total":0.5}}}}"#;
    let mut original = FileUsage::default();
    let mut fork = FileUsage::default();
    parse_pi_record(&record(line), &mut original, 0, &mut seen);
    parse_pi_record(&record(line), &mut fork, 0, &mut seen);
    assert_eq!(bucket_tokens(&original).processed(), 134);
    assert_eq!(bucket_tokens(&original).reasoning, 12);
    assert!(fork.buckets.is_empty());
    let accumulator = original.buckets.values().next().unwrap();
    assert_eq!(accumulator.reported_cost_microusd, 500_000);
}

#[test]
fn usage_is_never_dropped_for_lacking_a_known_project() {
    // No working directory appears anywhere in this record, and none is needed.
    let mut file = FileUsage::default();
    parse_pi_record(
        &record(
            r#"{"type":"message","timestamp":"2026-09-08T12:10:00Z","message":{"role":"assistant","usage":{"input":2,"output":3}}}"#,
        ),
        &mut file,
        0,
        &mut HashSet::new(),
    );
    assert_eq!(bucket_tokens(&file).processed(), 5);
}

#[test]
fn lookback_is_finite() {
    assert!(valid_lookback_days(1));
    assert!(valid_lookback_days(365));
    assert!(!valid_lookback_days(0));
    assert!(!valid_lookback_days(366));
}

fn scan(status: UsageSourceStatus, file: FileUsage) -> HarnessScan {
    HarnessScan {
        spec: HarnessSpec {
            id: "pi".to_string(),
            display_name: "Pi".to_string(),
        },
        scan: ProviderScan {
            status,
            files: vec![file],
        },
    }
}

fn one_day(model: &str, usage: ParsedUsage) -> FileUsage {
    let mut file = FileUsage::default();
    row_model(&mut file, Some(model));
    file.record(Utc::now().timestamp(), 0, usage);
    file
}

#[test]
fn recorded_cost_is_kept_and_the_rest_is_estimated_at_list_price() {
    let priced = ParsedUsage::input_excludes_cache(1_000, 0, 0, 0, 0, Some(2_000_000));
    let unpriced_by_harness = ParsedUsage::input_excludes_cache(1_000, 0, 0, 0, 0, None);
    let mut file = FileUsage::default();
    row_model(&mut file, Some("gpt-5.2-codex"));
    let now = Utc::now().timestamp();
    file.record(now, 0, priced);
    file.record(now, 0, unpriced_by_harness);
    let report = build_report(vec![scan(UsageSourceStatus::Available, file)], 7, 0);
    let rate = pricing::rate_for("gpt-5.2-codex").expect("snapshot prices gpt-5.2-codex");
    assert_eq!(report.buckets.len(), 1);
    let bucket = &report.buckets[0];
    assert!((bucket.cost_usd - (2.0 + 1_000.0 * rate.input)).abs() < 1e-9);
    assert_eq!(bucket.unpriced_tokens, 0);
}

#[test]
fn tokens_of_an_unknown_model_are_reported_unpriced_not_free() {
    let file = one_day(
        "some-private-model",
        ParsedUsage::input_excludes_cache(40, 2, 0, 0, 0, None),
    );
    let report = build_report(vec![scan(UsageSourceStatus::Available, file)], 7, 0);
    assert_eq!(report.buckets[0].cost_usd, 0.0);
    assert_eq!(report.buckets[0].unpriced_tokens, 42);
}

#[test]
fn files_of_one_harness_merge_into_one_bucket_per_day_and_model() {
    let usage = ParsedUsage::input_excludes_cache(1, 1, 0, 0, 0, None);
    let mut harness = scan(UsageSourceStatus::Available, one_day("m", usage));
    harness.scan.files.push(one_day("m", usage));
    let report = build_report(vec![harness], 7, 0);
    assert_eq!(report.buckets.len(), 1);
    assert_eq!(report.buckets[0].tokens.output_tokens, 2);
}

#[test]
fn a_harness_status_reflects_how_completely_it_was_read() {
    for (status, expected) in [
        (UsageSourceStatus::Available, HarnessReadStatus::Ok),
        (UsageSourceStatus::Limited, HarnessReadStatus::Partial),
        (UsageSourceStatus::Partial, HarnessReadStatus::Partial),
        (UsageSourceStatus::Absent, HarnessReadStatus::Missing),
        (UsageSourceStatus::Unavailable, HarnessReadStatus::Failed),
    ] {
        let report = build_report(vec![scan(status, FileUsage::default())], 7, 0);
        assert_eq!(report.harnesses[0].status, expected);
    }
}

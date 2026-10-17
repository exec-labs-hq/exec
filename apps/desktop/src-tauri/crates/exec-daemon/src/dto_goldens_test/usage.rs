//! Canonical `UsageReport` produced by the real usage service.

use exec_domain::agent_sessions::integrations::capabilities;
use exec_domain::agent_sessions::integrations::EnabledIntegration;
use exec_domain::agent_sessions::usage::CodingHarnessUsageService;
use serde_json::{json, Value};

pub(super) fn golden() -> Value {
    let home = tempfile::tempdir().unwrap();
    let sessions = home.path().join(".codex/sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    std::fs::write(
        sessions.join("rollout.jsonl"),
        format!(
            r#"{{"type":"token_usage_record","timestamp":"{now}","payload":{{"response_id":"r1","usage":{{"input_tokens":92000,"cached_input_tokens":80000,"output_tokens":3000}}}}}}"#
        ),
    )
    .unwrap();
    let (session_source, usage_source) = capabilities("codex");
    let integration = EnabledIntegration {
        id: "codex".into(),
        display_name: "Codex".into(),
        session_source,
        usage_source,
    };
    let mut report = CodingHarnessUsageService::new().report(home.path(), vec![integration], 7);
    assert_eq!((report.harnesses.len(), report.buckets.len()), (1, 1));
    // Pin the clock- and pricing-dependent values; the shape stays the real DTO.
    report.generated_at = 1_760_000_000;
    report.pricing_as_of = "2026-10-08";
    let bucket = &mut report.buckets[0];
    bucket.day = "2026-10-16".into();
    bucket.model = "gpt-5.2-codex".into();
    bucket.cost_usd = 1.25;
    bucket.unpriced_tokens = 0;
    bucket.tokens.uncached_input_tokens = 12_000;
    bucket.tokens.cache_read_tokens = 80_000;
    bucket.tokens.cache_write_tokens = 4_000;
    bucket.tokens.output_tokens = 3_000;
    bucket.tokens.reasoning_tokens = 1_000;
    json!({ "UsageReport": serde_json::to_value(report).unwrap() })
}

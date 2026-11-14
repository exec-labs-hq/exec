//! Live Settings > Agents connection verification (`harness_verify_connection`)
//! over `execd.sock` + SQLite under stripped macOS GUI `env -i`.

mod live_universal_managed_agents_support;

use live_universal_managed_agents_support::LiveQaDaemon;
use serde_json::json;

#[test]
#[ignore = "hits live local coding agent CLIs and vendor APIs; run explicitly during QA"]
fn live_settings_verify_connection_ping_and_human_errors() {
    let env = LiveQaDaemon::boot_for_project();
    let client = &env.client;

    let omp_res = client
        .call(
            "harness_verify_connection",
            json!({ "harness_id": "omp", "enable_on_success": true }),
            "verify-omp",
            35_000,
        )
        .expect("omp verify");
    println!("[LIVE VERIFY] omp -> {omp_res}");
    assert_eq!(
        omp_res["check"]["ok"], true,
        "OMP live ping must succeed over execd.sock: {omp_res}"
    );
    assert_eq!(omp_res["check"]["status"], "ready");
    assert_eq!(omp_res["inventory"]["items"][0]["enabled"], true);

    let copilot_res = client
        .call(
            "harness_verify_connection",
            json!({ "harness_id": "copilot", "enable_on_success": true }),
            "verify-copilot",
            35_000,
        )
        .expect("copilot verify");
    println!("[LIVE VERIFY] copilot -> {copilot_res}");
    assert_eq!(copilot_res["check"]["ok"], true);
    assert_eq!(copilot_res["check"]["status"], "ready");
    assert_eq!(copilot_res["inventory"]["items"][0]["enabled"], true);

    let billing_res = client
        .call(
            "harness_verify_connection",
            json!({ "harness_id": "kimi_code", "enable_on_success": true }),
            "verify-kimi",
            35_000,
        )
        .expect("kimi_code verify");
    println!("[LIVE VERIFY] kimi_code -> {billing_res}");
    assert_eq!(billing_res["check"]["ok"], false);
    assert_eq!(billing_res["check"]["status"], "billing_required");
    assert_eq!(billing_res["inventory"]["items"][0]["enabled"], false);
    let billing_msg = billing_res["check"]["message"].as_str().unwrap_or("");
    assert!(!billing_msg.contains('{') && billing_msg.contains("billing"));

    let auth_res = client
        .call(
            "harness_verify_connection",
            json!({ "harness_id": "claude_code", "enable_on_success": true }),
            "verify-claude",
            35_000,
        )
        .expect("claude_code verify");
    println!("[LIVE VERIFY] claude_code -> {auth_res}");
    assert_eq!(auth_res["check"]["ok"], false);
    assert_eq!(auth_res["check"]["status"], "sign_in_required");
    assert_eq!(auth_res["inventory"]["items"][0]["enabled"], false);
}

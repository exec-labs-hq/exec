//! The real MCP hub must refuse malformed input before any report effect.
use super::*;

fn unchanged(fx: &Fixture) {
    let db = fx.store.lock_connection().unwrap();
    let phase: String = db
        .query_row(
            "SELECT phase||'|'||COALESCE(verdict,'none') FROM runs WHERE id='run-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(phase, "running|none");
    for table in ["loop_run_reports", "notifications", "loop_run_events"] {
        let count: i64 = db
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 0, "{table}");
    }
    assert!(fx.events.0.lock().unwrap().is_empty());
}

fn invalid(result: Value) {
    assert_eq!(result["isError"], true, "{result}");
    assert_eq!(
        result["structuredContent"]["code"], "invalid_arguments",
        "{result}"
    );
}

#[test]
fn malformed_optional_reports_are_not_discarded_before_settlement() {
    for report in [
        json!(42),
        json!({"markdown":"body"}),
        json!(null),
        json!(true),
        json!(["body"]),
    ] {
        let fx = fixture();
        let (mut agent, _) = Agent::connect(&fx.hub, Some(&fx.token));
        invalid(agent.call(
            "loop_report",
            json!({"status":"achieved","summary":"Done","report":report}),
        ));
        unchanged(&fx);
    }
}

#[test]
fn malformed_or_out_of_range_history_limits_are_not_defaulted_or_clamped() {
    let fx = fixture();
    let (mut agent, _) = Agent::connect(&fx.hub, Some(&fx.token));
    for limit in [
        json!(0),
        json!(11),
        json!("3"),
        json!(null),
        json!(1.5),
        json!(true),
        json!([]),
    ] {
        invalid(agent.call("loop_history", json!({"limit":limit})));
    }
    invalid(agent.call("loop_history", json!({"limit":3,"user_id":"other"})));
    unchanged(&fx);
}

#[test]
fn unknown_status_and_report_arguments_never_choose_other_authority() {
    let fx = fixture();
    let (mut agent, _) = Agent::connect(&fx.hub, Some(&fx.token));
    invalid(agent.call("loop_status", json!({"run_id":"foreign"})));
    invalid(agent.call(
        "loop_report",
        json!({"status":"achieved","summary":"Done","user_id":"other"}),
    ));
    unchanged(&fx);
}

#[test]
fn valid_optional_reports_and_history_boundaries_keep_their_existing_contract() {
    for body in [None, Some("# Saved deliverable")] {
        let fx = fixture();
        let (mut agent, _) = Agent::connect(&fx.hub, Some(&fx.token));
        for args in [json!({}), json!({"limit":1}), json!({"limit":10})] {
            let result = agent.call("loop_history", args);
            assert_ne!(result["isError"], true, "{result}");
        }
        let mut args = json!({"status":"achieved","summary":"Done"});
        if let Some(body) = body {
            args["report"] = json!(body);
        }
        assert_eq!(text(&agent.call("loop_report", args))["accepted"], true);
        let saved: Option<String> = fx
            .store
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT markdown FROM loop_run_reports WHERE run_id='run-1'",
                [],
                |row| row.get(0),
            )
            .ok();
        assert_eq!(saved.as_deref(), body);
    }
}

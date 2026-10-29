//! A chat's Swarm switch, as the agent in it meets it: refused, told, and free to be switched back.

use exec_mcp_hub::{OrchestrationAccess, Principal, Provider};
use exec_mcp_protocol::tool::ToolError;
use serde_json::{json, Value};

use super::support::{code_of, fixture, scope, Fixture};

fn switch(f: &Fixture, on: bool) {
    assert!(f
        .store
        .set_conversation_swarm_enabled("user-1", "conv-root", on)
        .unwrap());
}

fn start_one(f: &Fixture, name: &str, key: &str) -> Result<Value, ToolError> {
    f.root(
        "orchestration_delegate",
        json!({ "items": [{ "name": name, "role": "investigator", "task": "Map the API.", "key": key }] }),
    )
}

fn workers(f: &Fixture) -> i64 {
    f.store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM orchestration_workers", [], |r| {
            r.get(0)
        })
        .unwrap()
}

#[test]
fn with_swarm_off_the_agent_is_refused_in_plain_words_and_nothing_starts() {
    let f = fixture();
    switch(&f, false);
    let before = workers(&f);
    let error = start_one(&f, "scan", "k1").unwrap_err();
    assert_eq!(code_of(&error), "swarm_off");
    assert!(
        error.message.contains("Swarm is off in this chat"),
        "{}",
        error.message
    );
    assert_eq!(workers(&f), before);
}

#[test]
fn the_catalog_stays_callable_and_says_why_when_swarm_is_off() {
    let f = fixture();
    switch(&f, false);
    let catalog = f.root("orchestration_catalog", json!({})).unwrap();
    assert_eq!(
        catalog["swarm"],
        json!({ "enabled": false, "reason": "off_for_this_chat" })
    );
    assert_eq!(catalog["adhoc"]["allowed"], false);
    assert_eq!(catalog["capacity"]["rsiSwarmEnabled"], false);

    switch(&f, true);
    let catalog = f.root("orchestration_catalog", json!({})).unwrap();
    assert_eq!(catalog["swarm"], json!({ "enabled": true, "reason": null }));
    assert_eq!(catalog["adhoc"]["allowed"], true);
}

#[test]
fn the_top_level_guidance_never_states_the_switch_it_cannot_keep_current() {
    let f = fixture();
    let read = |f: &Fixture| {
        f.provider
            .instructions_for(&Principal::Conversation(scope(
                "conv-root",
                OrchestrationAccess::Delegate,
            )))
            .unwrap()
    };
    switch(&f, false);
    let off = read(&f);
    switch(&f, true);
    // Guidance is read once, when the agent connects, so it points at the live answer instead of
    // claiming one that a later switch would make false.
    assert_eq!(read(&f), off);
    assert!(
        off.contains("call orchestration_catalog") && off.contains("swarm.enabled"),
        "{off}"
    );
}

#[test]
fn switching_off_mid_run_stops_new_starts_but_replays_and_running_work_are_untouched() {
    let f = fixture();
    switch(&f, true);
    let first = start_one(&f, "scan", "k1").unwrap();
    let running = workers(&f);

    switch(&f, false);
    assert_eq!(
        start_one(&f, "scan", "k1").unwrap(),
        first,
        "a repeated call still returns its receipts"
    );
    assert_eq!(
        code_of(&start_one(&f, "probe", "k2").unwrap_err()),
        "swarm_off"
    );
    assert_eq!(workers(&f), running, "what was running keeps running");

    switch(&f, true);
    assert!(
        start_one(&f, "probe", "k2").is_ok(),
        "switching back on works at once"
    );
}

#[test]
fn a_lead_below_the_chat_cannot_keep_starting_agents_after_the_switch_is_off() {
    let f = fixture();
    f.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET role='orchestrator' WHERE id='worker-a'",
            [],
        )
        .unwrap();
    switch(&f, false);
    let error = f
        .call(
            "conv-a",
            "call-a",
            "orchestration_delegate",
            json!({ "items": [{ "name": "sub", "role": "investigator", "task": "Look deeper." }] }),
        )
        .unwrap_err();
    assert_eq!(code_of(&error), "swarm_off");
}

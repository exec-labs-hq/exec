//! The per-session direct-memory limit is enforced before any additional write.

mod support;

use std::sync::Arc;

use exec_mcp_hub::Provider;
use exec_memory_protocol::{MemoryOp, MemoryResult, SettingsPatch};
use serde_json::json;

use support::memory_fixture::{make_call, MemoryTestFixture};

#[tokio::test(flavor = "multi_thread")]
async fn remember_deadline_covers_the_bounded_classifier_path() {
    let fixture = MemoryTestFixture::setup().await;
    let descriptor = fixture
        .provider
        .catalog()
        .into_iter()
        .find(|tool| tool.name == "memory_remember")
        .expect("memory_remember is registered");
    assert!(descriptor.timeout_ms.unwrap_or_default() >= 60_000);
    fixture.shutdown_signal.trigger();
}

#[tokio::test(flavor = "multi_thread")]
async fn configured_session_cap_is_enforced() {
    let fixture = MemoryTestFixture::setup().await;
    let provider = &fixture.provider;
    set_write_cap(&fixture, 2).await;

    for index in 0..2 {
        let output = provider
            .call(make_call(
                "session_a",
                "memory_remember",
                json!({
                    "title": format!("Record {index}"),
                    "lines": [format!("Remember unique workflow item {index}.")],
                    "scope": "global",
                    "decision": { "action": "new" }
                }),
            ))
            .expect("write before the cap succeeds");
        assert_eq!(output.value["outcome"], "created");
    }

    let capped = provider
        .call(make_call(
            "session_a",
            "memory_remember",
            json!({
                "title": "One too many",
                "lines": ["This must not be stored."],
                "scope": "global"
            }),
        ))
        .expect("the cap is a domain outcome, not a tool failure");
    assert_eq!(capped.value["outcome"], "refused");
    assert_eq!(capped.value["reason"]["reason"], "session_cap");

    fixture.shutdown_signal.trigger();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn concurrent_writes_reserve_the_last_session_slot() {
    let fixture = MemoryTestFixture::setup().await;
    set_write_cap(&fixture, 1).await;
    let barrier = Arc::new(tokio::sync::Barrier::new(2));
    let first = tokio::spawn(remember_after_barrier(
        fixture.provider.clone(),
        barrier.clone(),
        "Concurrent first".into(),
    ));
    let second = tokio::spawn(remember_after_barrier(
        fixture.provider.clone(),
        barrier,
        "Concurrent second".into(),
    ));
    let (first, second) = tokio::join!(first, second);
    let outcomes = [
        first
            .expect("first task joins")
            .expect("first call succeeds")
            .value,
        second
            .expect("second task joins")
            .expect("second call succeeds")
            .value,
    ];

    assert_eq!(
        outcomes
            .iter()
            .filter(|outcome| outcome["outcome"] == "created")
            .count(),
        1
    );
    assert_eq!(
        outcomes
            .iter()
            .filter(|outcome| outcome["reason"]["reason"] == "session_cap")
            .count(),
        1
    );

    fixture.shutdown_signal.trigger();
}

async fn set_write_cap(fixture: &MemoryTestFixture, cap: u32) {
    let result = fixture
        .manager
        .query(MemoryOp::UpdateMemorySettings {
            patch: SettingsPatch {
                agent_session_write_cap: Some(cap),
                ..Default::default()
            },
        })
        .await
        .expect("settings update succeeds");
    let MemoryResult::MemorySettings(settings) = result else {
        panic!("settings update must return settings");
    };
    assert_eq!(settings.agent_session_write_cap, cap);
}

async fn remember_after_barrier(
    provider: Arc<exec_daemon::memory::MemoryProvider>,
    barrier: Arc<tokio::sync::Barrier>,
    title: String,
) -> Result<exec_mcp_protocol::tool::ToolOutput, exec_mcp_protocol::tool::ToolError> {
    barrier.wait().await;
    provider.call(make_call(
        "session_a",
        "memory_remember",
        json!({
            "title": title,
            "lines": [format!("Remember {title}.")],
            "scope": "global",
            "decision": { "action": "new" }
        }),
    ))
}

use std::time::Duration;

use tempfile::tempdir;

use super::*;

#[test]
fn commercial_mode_is_always_enabled_regardless_of_provider_state() {
    let dir = tempdir().unwrap();
    std::fs::write(
        dir.path().join(OSS_PROVIDERS_FILENAME),
        r#"{"version":1,"openrouter":{"state":"cleared"}}"#,
    )
    .unwrap();

    for flag in [
        None,
        Some(""),
        Some("0"),
        Some("false"),
        Some("FALSE"),
        Some("no"),
    ] {
        let gate = OssMemoryGate::from_data_root_with_env(dir.path(), flag, None);
        assert!(!gate.is_oss_mode());
        assert!(gate.is_enabled());
        gate.set_openrouter_configured(false);
        assert!(
            gate.is_enabled(),
            "commercial mode must never disable memory"
        );
    }
}

#[test]
fn oss_mode_resolves_saved_cleared_and_env_fallback_precedence() {
    let dir = tempdir().unwrap();

    // Missing file -> falls back to OPENROUTER_API_KEY env.
    let unconfigured = OssMemoryGate::from_data_root_with_env(dir.path(), Some("1"), None);
    assert!(unconfigured.is_oss_mode());
    assert!(!unconfigured.is_enabled());

    let from_env = OssMemoryGate::from_data_root_with_env(
        dir.path(),
        Some(" true "),
        Some("  sk-or-env-key  "),
    );
    assert!(from_env.is_oss_mode());
    assert!(from_env.is_enabled());

    // Explicit "set" with non-empty key overrides missing env.
    std::fs::write(
        dir.path().join(OSS_PROVIDERS_FILENAME),
        r#"{"version":1,"openrouter":{"state":"set","api_key":"sk-or-saved"}}"#,
    )
    .unwrap();
    let saved = OssMemoryGate::from_data_root_with_env(dir.path(), Some("TRUE"), None);
    assert!(saved.is_enabled());

    // Explicit "cleared" overrides non-empty startup env!
    std::fs::write(
        dir.path().join(OSS_PROVIDERS_FILENAME),
        r#"{"version":1,"openrouter":{"state":"cleared"}}"#,
    )
    .unwrap();
    let cleared =
        OssMemoryGate::from_data_root_with_env(dir.path(), Some("1"), Some("sk-or-env-still-set"));
    assert!(!cleared.is_enabled());

    // Null/omitted openrouter entry falls back to startup env.
    std::fs::write(
        dir.path().join(OSS_PROVIDERS_FILENAME),
        r#"{"version":1,"gemini":{"state":"set","api_key":"gem"},"openrouter":null}"#,
    )
    .unwrap();
    let untouched_with_env =
        OssMemoryGate::from_data_root_with_env(dir.path(), Some("1"), Some("sk-or-env"));
    assert!(untouched_with_env.is_enabled());
    let untouched_blank_env =
        OssMemoryGate::from_data_root_with_env(dir.path(), Some("1"), Some("   "));
    assert!(!untouched_blank_env.is_enabled());
}

#[tokio::test]
async fn wait_until_enabled_suspends_without_polling_and_wakes_all_waiters() {
    let gate = OssMemoryGate::new(true, false);
    assert!(!gate.is_enabled());

    let mut waiters = Vec::new();
    for _ in 0..3 {
        let g = gate.clone();
        waiters.push(tokio::spawn(async move {
            g.wait_until_enabled().await;
        }));
    }

    tokio::task::yield_now().await;
    for waiter in &waiters {
        assert!(
            !waiter.is_finished(),
            "waiter must stay parked while disabled"
        );
    }

    gate.set_openrouter_configured(true);
    for waiter in waiters {
        tokio::time::timeout(Duration::from_secs(1), waiter)
            .await
            .expect("waiter woke promptly")
            .expect("waiter joined cleanly");
    }
    assert!(gate.is_enabled());

    gate.set_openrouter_configured(false);
    assert!(!gate.is_enabled());
    assert!(
        tokio::time::timeout(Duration::from_millis(15), gate.wait_until_enabled())
            .await
            .is_err(),
        "disabling must re-gate subsequent waits"
    );
}

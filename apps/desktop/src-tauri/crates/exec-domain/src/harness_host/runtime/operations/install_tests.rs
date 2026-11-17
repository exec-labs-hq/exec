use super::{harness_install_agent, install_plan_for_harness, InstallPlan};

#[test]
fn npm_channels_match_official_packages_and_always_request_latest() {
    for (id, package) in [
        ("claude_code", "@anthropic-ai/claude-code@latest"),
        ("codex", "@openai/codex@latest"),
        ("copilot", "@github/copilot@latest"),
        ("pi", "@earendil-works/pi-coding-agent@latest"),
        ("kimi_code", "@moonshot-ai/kimi-code@latest"),
        ("opencode", "@opencode/cli@latest"),
    ] {
        assert_eq!(
            install_plan_for_harness(id),
            Some(InstallPlan::Npm(package)),
            "{id}"
        );
    }
}

#[test]
fn script_channels_are_https_and_use_only_reviewed_interpreters() {
    for id in [
        "grok_build",
        "antigravity_cli",
        "cursor",
        "muse_code",
        "hermes",
        "omp",
        "terminal:curated:prime_agent",
        "terminal:curated:droid",
        "terminal:curated:mistral_vibe",
    ] {
        let Some(InstallPlan::Script { url, interpreter }) = install_plan_for_harness(id) else {
            panic!("missing script installer for {id}");
        };
        let url = url::Url::parse(url).unwrap();
        assert_eq!(url.scheme(), "https");
        assert!(url.username().is_empty() && url.password().is_none());
        assert!(matches!(interpreter, "/bin/bash" | "/bin/sh"));
    }
}

#[test]
fn plans_exist_only_for_reviewed_harnesses() {
    assert!(install_plan_for_harness("claude_code").is_some());
    assert!(install_plan_for_harness("codex").is_some());
    for id in [
        "opencode",
        "kimi_code",
        "grok_build",
        "antigravity_cli",
        "cursor",
        "muse_code",
        "hermes",
        "omp",
        "terminal:curated:prime_agent",
        "terminal:curated:droid",
        "terminal:curated:mistral_vibe",
    ] {
        assert!(
            install_plan_for_harness(id).is_some(),
            "missing installer for {id}"
        );
    }
    assert!(install_plan_for_harness("").is_none());
    assert!(install_plan_for_harness("../codex").is_none());
    assert!(install_plan_for_harness("terminal:custom:codex").is_none());
    assert!(install_plan_for_harness("https://example.com/install.sh").is_none());
}

#[tokio::test]
async fn an_unplanned_harness_is_refused_before_anything_is_launched() {
    let error = harness_install_agent("unknown".to_owned())
        .await
        .expect_err("no reviewed plan");
    assert_eq!(error.code, "harness_install_unavailable");
    assert!(!error.retryable);
}

#[tokio::test]
async fn an_in_flight_launch_is_refused_instead_of_queued() {
    let _guard = super::INSTALL_LAUNCH_LOCK.lock().await;
    let result = tokio::time::timeout(
        std::time::Duration::from_millis(100),
        harness_install_agent("codex".to_owned()),
    )
    .await
    .expect("a second install must return immediately");
    assert_eq!(
        result.expect_err("launch already in progress").code,
        "harness_install_busy"
    );
}

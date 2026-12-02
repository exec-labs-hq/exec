use super::{
    harness_install_agent, harness_install_agent_with, install_plan_for_harness,
    resolve_npm_in_paths, InstallPlan,
};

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

#[tokio::test]
async fn npm_install_plan_returns_npm_missing_without_opening_terminal_while_script_still_runs() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    let terminal_launches = Arc::new(AtomicUsize::new(0));
    let script_launches = Arc::new(AtomicUsize::new(0));

    let empty_dir = tempfile::tempdir().unwrap();
    let empty_paths = vec![empty_dir.path().to_path_buf()];

    let launches = terminal_launches.clone();
    let scripts = script_launches.clone();
    let paths = empty_paths.clone();
    let err = harness_install_agent_with(
        "codex",
        move || async move { resolve_npm_in_paths(&paths) },
        move |_| {
            let launches = launches.clone();
            async move {
                launches.fetch_add(1, Ordering::SeqCst);
                Ok(())
            }
        },
        move |_, _| {
            let scripts = scripts.clone();
            async move {
                scripts.fetch_add(1, Ordering::SeqCst);
                Ok(())
            }
        },
    )
    .await
    .expect_err("missing npm must refuse before opening Terminal");
    assert_eq!(err.code, "harness_install_npm_missing");
    assert!(!err.retryable);
    assert_eq!(terminal_launches.load(Ordering::SeqCst), 0);
    assert_eq!(script_launches.load(Ordering::SeqCst), 0);

    // Script-based Antigravity install still succeeds without npm present.
    let launches = terminal_launches.clone();
    let scripts = script_launches.clone();
    let paths = empty_paths;
    harness_install_agent_with(
        "antigravity_cli",
        move || async move { resolve_npm_in_paths(&paths) },
        move |_| {
            let launches = launches.clone();
            async move {
                launches.fetch_add(1, Ordering::SeqCst);
                Ok(())
            }
        },
        move |url, interpreter| {
            let scripts = scripts.clone();
            async move {
                assert_eq!(url, "https://antigravity.google/cli/install.sh");
                assert_eq!(interpreter, "/bin/bash");
                scripts.fetch_add(1, Ordering::SeqCst);
                Ok(())
            }
        },
    )
    .await
    .expect("script installer does not require npm");
    assert_eq!(terminal_launches.load(Ordering::SeqCst), 0);
    assert_eq!(script_launches.load(Ordering::SeqCst), 1);

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let npm = empty_dir.path().join("npm");
        std::fs::write(&npm, "#!/bin/sh\nexit 0\n").unwrap();
        std::fs::set_permissions(&npm, std::fs::Permissions::from_mode(0o755)).unwrap();
        let paths_with_npm = vec![empty_dir.path().to_path_buf()];
        assert_eq!(resolve_npm_in_paths(&paths_with_npm), Some(npm));
    }
}

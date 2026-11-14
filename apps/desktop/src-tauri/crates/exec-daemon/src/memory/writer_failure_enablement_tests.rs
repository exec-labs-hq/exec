//! A saved writer route for a promoted curated agent runs without a managed
//! opt-in, never writes one, and still honors every way of turning it off.

use super::*;
use exec_domain::store::{PublicUser, Store};
use tempfile::TempDir;

const USER: &str = "user-1";

struct Fixture {
    runtime: Arc<HarnessHostRuntime>,
    store: Arc<Store>,
    _directory: TempDir,
}

fn fixture() -> Fixture {
    let directory = tempfile::tempdir().unwrap();
    let store = Arc::new(Store::open_in_memory().unwrap());
    store
        .upsert_user(&PublicUser {
            id: USER.into(),
            email: "dev@example.test".into(),
            email_verified: true,
            display_name: "Dev".into(),
            given_name: String::new(),
            family_name: String::new(),
            avatar_url: String::new(),
        })
        .unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        store.clone(),
        directory.path().join("artifacts"),
        None,
        "test".into(),
    ));
    Fixture {
        runtime,
        store,
        _directory: directory,
    }
}

impl Fixture {
    /// Readiness the way inventory reports an agent with no managed opt-in.
    async fn check(&self, id: &str, readiness: HarnessReadiness) -> Option<WriterUnavailable> {
        writer_unavailable(self.runtime.clone(), USER, id, Some(false), &readiness).await
    }

    fn disable(&self, key: &str) {
        self.store.set_harness_enabled(USER, key, true, 1).unwrap();
    }
}

#[tokio::test]
async fn promoted_agents_with_no_opt_in_run_and_nothing_is_written() {
    let fx = fixture();
    for id in [
        "copilot",
        "kimi_code",
        "grok_build",
        "cursor",
        "hermes",
        "antigravity_cli",
    ] {
        assert_eq!(fx.check(id, HarnessReadiness::Ready).await, None, "{id}");
    }
    assert!(fx.store.enabled_harness_ids(USER).unwrap().is_empty());
    assert_eq!(fx.store.harness_enablement(USER, "copilot").unwrap(), None);
}

#[tokio::test]
async fn legacy_sentinels_and_an_explicit_managed_off_still_disable_the_writer() {
    let fx = fixture();
    fx.disable("!terminal:curated:copilot");
    fx.disable("!kimi_code");
    fx.disable("!terminal:curated:antigravity");
    fx.store
        .set_harness_enabled(USER, "cursor", false, 2)
        .unwrap();
    for id in ["copilot", "kimi_code", "antigravity_cli", "cursor"] {
        assert_eq!(
            fx.check(id, HarnessReadiness::Ready).await,
            Some(WriterUnavailable::Disabled),
            "{id}"
        );
    }
    assert_eq!(fx.check("grok_build", HarnessReadiness::Ready).await, None);
}

#[tokio::test]
async fn ordinary_managed_agents_stay_opt_in() {
    let fx = fixture();
    for id in ["codex", "claude_code", "muse_code", "omp", "pi"] {
        assert_eq!(
            fx.check(id, HarnessReadiness::Ready).await,
            Some(WriterUnavailable::Disabled),
            "{id}"
        );
    }
}

#[tokio::test]
async fn a_permitted_agent_still_reports_missing_or_signed_out() {
    let fx = fixture();
    for (readiness, expected) in [
        (
            HarnessReadiness::NotInstalled,
            WriterUnavailable::NotInstalled,
        ),
        (HarnessReadiness::NeedsSignIn, WriterUnavailable::SignedOut),
        (HarnessReadiness::Incompatible, WriterUnavailable::Failed),
        (HarnessReadiness::Error, WriterUnavailable::Failed),
    ] {
        assert_eq!(fx.check("copilot", readiness).await, Some(expected));
    }
    let enabled = writer_unavailable(
        fx.runtime.clone(),
        USER,
        "codex",
        Some(true),
        &HarnessReadiness::Ready,
    )
    .await;
    assert_eq!(enabled, None);
}

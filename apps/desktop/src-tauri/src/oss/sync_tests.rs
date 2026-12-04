//! Provider key pushes: authentication, retry, supersession and last-write-wins convergence.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::net::TcpListener;

use super::api_sync::{put_providers, sync_with};
use super::store::OssProvidersPatch;
use super::sync_retry::{push_with_retry, Outcome, SyncError};
use super::sync_test_support::{fake_api, serve};
use super::{OssState, ResolvedOssKeys};

fn base(port: u16) -> String {
    format!("http://127.0.0.1:{port}")
}

fn oss_state(dir: &std::path::Path) -> Arc<OssState> {
    OssState::open_with_env(dir, true, |_| None)
}

fn patch(json: serde_json::Value) -> OssProvidersPatch {
    serde_json::from_value(json).unwrap()
}

fn keys(gemini: &str, openrouter: &str) -> ResolvedOssKeys {
    ResolvedOssKeys {
        gemini: Some(gemini.into()),
        openrouter: Some(openrouter.into()),
    }
}

#[tokio::test]
async fn put_sends_the_bearer_and_both_keys_and_classifies_failures() {
    let api = fake_api(vec![503, 401, 400]).await;
    let url = super::api_sync::resolve_loopback_providers_url(Some(&base(api.port))).unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let secret = "t".repeat(64);
    assert_eq!(
        put_providers(&client, &url, &secret, &keys("g", "o"), || false).await,
        Err(SyncError::Rejected(503))
    );
    assert_eq!(
        put_providers(&client, &url, &secret, &keys("g", "o"), || false).await,
        Err(SyncError::Rejected(401))
    );
    assert_eq!(
        put_providers(&client, &url, &secret, &keys("g", "o"), || false).await,
        Err(SyncError::Rejected(400))
    );
    assert_eq!(
        put_providers(&client, &url, &secret, &keys("g", "o"), || false).await,
        Ok(())
    );
    let fourth = api.seen.lock().unwrap()[3].clone();
    assert_eq!(fourth.authorization, format!("Bearer {secret}"));
    assert_eq!(fourth.if_match, "\"test-revision-1\"");
    assert_eq!(
        fourth.body,
        serde_json::json!({"gemini_api_key": "g", "openrouter_api_key": "o"})
    );
    assert_eq!(
        put_providers(&client, &url, &secret, &keys("old", "old"), || true).await,
        Err(SyncError::Superseded)
    );
    assert_eq!(
        api.seen.lock().unwrap().len(),
        4,
        "no PUT for obsolete local state"
    );

    let closed = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dead = closed.local_addr().unwrap().port();
    drop(closed);
    let dead_url = super::api_sync::resolve_loopback_providers_url(Some(&base(dead))).unwrap();
    assert_eq!(
        put_providers(&client, &dead_url, &secret, &keys("g", "o"), || false).await,
        Err(SyncError::Unreachable),
        "an unreachable API is an error, never a silent success"
    );
}

#[tokio::test]
async fn retry_ladder_is_bounded_stops_on_permanent_errors_and_when_superseded() {
    let ladder = [Duration::ZERO; 4];
    let attempts = Mutex::new(0);
    let outcome = push_with_retry(
        &ladder,
        || false,
        || async {
            let mut n = attempts.lock().unwrap();
            *n += 1;
            if *n < 3 {
                Err(SyncError::Unreachable)
            } else {
                Ok(())
            }
        },
    )
    .await;
    assert_eq!((outcome, *attempts.lock().unwrap()), (Outcome::Synced, 3));

    let attempts = Mutex::new(0);
    let outcome = push_with_retry(
        &ladder,
        || false,
        || async {
            *attempts.lock().unwrap() += 1;
            Err(SyncError::Rejected(503))
        },
    )
    .await;
    assert_eq!(
        (outcome, *attempts.lock().unwrap()),
        (Outcome::Failed(SyncError::Rejected(503)), 4)
    );

    for permanent in [
        SyncError::Rejected(400),
        SyncError::InvalidUrl,
        SyncError::TokenUnavailable,
    ] {
        let attempts = Mutex::new(0);
        let outcome = push_with_retry(
            &ladder,
            || false,
            || async {
                *attempts.lock().unwrap() += 1;
                Err(permanent)
            },
        )
        .await;
        assert_eq!(
            (outcome, *attempts.lock().unwrap()),
            (Outcome::Failed(permanent), 1)
        );
    }

    let attempts = Mutex::new(0);
    let outcome = push_with_retry(
        &ladder,
        || *attempts.lock().unwrap() >= 1,
        || async {
            *attempts.lock().unwrap() += 1;
            Err(SyncError::Unreachable)
        },
    )
    .await;
    assert_eq!(
        (outcome, *attempts.lock().unwrap()),
        (Outcome::Superseded, 1)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn go_that_comes_online_after_the_first_attempts_still_receives_the_keys() {
    let reserved = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = reserved.local_addr().unwrap().port();
    drop(reserved);
    let dir = tempfile::tempdir().unwrap();
    let state = oss_state(dir.path());
    state
        .apply_patch(patch(
            serde_json::json!({"geminiApiKey": "gem-key", "openrouterApiKey": "or-key"}),
        ))
        .unwrap();

    let seen = Arc::new(Mutex::new(Vec::new()));
    let late = seen.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(400)).await;
        let listener = TcpListener::bind(("127.0.0.1", port)).await.unwrap();
        serve(listener, vec![], late).await;
    });
    sync_with(&state, Some(&base(port)), |_| {}).await;

    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 1, "the retry reached the API once it was up");
    assert_eq!(
        seen[0].authorization,
        format!("Bearer {}", state.local_token().unwrap())
    );
    assert_eq!(seen[0].body["gemini_api_key"], "gem-key");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_newer_save_ends_the_older_pushes_retries() {
    let reserved = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = reserved.local_addr().unwrap().port();
    drop(reserved);
    let dir = tempfile::tempdir().unwrap();
    let state = oss_state(dir.path());
    state
        .apply_patch(patch(serde_json::json!({"geminiApiKey": "first"})))
        .unwrap();

    let writer = state.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(80)).await;
        writer
            .apply_patch(patch(serde_json::json!({"geminiApiKey": "second"})))
            .unwrap();
    });
    let started = Instant::now();
    sync_with(&state, Some(&base(port)), |_| {}).await;
    assert!(
        started.elapsed() < Duration::from_millis(1500),
        "superseded push must not run the whole ladder"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn save_a_remove_save_b_converges_go_and_the_daemon_on_b() {
    let api = fake_api(vec![]).await;
    let dir = tempfile::tempdir().unwrap();
    let state = oss_state(dir.path());
    let daemon_calls = Arc::new(Mutex::new(Vec::new()));

    state
        .apply_patch(patch(
            serde_json::json!({"geminiApiKey": "gemini-A", "openrouterApiKey": "router-A"}),
        ))
        .unwrap();
    state
        .apply_patch(patch(
            serde_json::json!({"geminiApiKey": null, "openrouterApiKey": null}),
        ))
        .unwrap();
    state
        .apply_patch(patch(
            serde_json::json!({"geminiApiKey": "gemini-B", "openrouterApiKey": "router-B"}),
        ))
        .unwrap();

    // The worst case for ordering: the pushes for the older saves run after, and concurrently with, B's.
    let mut tasks = Vec::new();
    for _ in 0..3 {
        let (state, calls, url) = (state.clone(), daemon_calls.clone(), base(api.port));
        tasks.push(tokio::spawn(async move {
            sync_with(&state, Some(&url), move |configured| {
                calls.lock().unwrap().push(configured)
            })
            .await;
        }));
    }
    for task in tasks {
        task.await.unwrap();
    }

    let seen = api.seen.lock().unwrap();
    assert!(!seen.is_empty());
    for push in seen.iter() {
        assert_eq!(
            push.body,
            serde_json::json!({"gemini_api_key": "gemini-B", "openrouter_api_key": "router-B"})
        );
    }
    assert!(daemon_calls
        .lock()
        .unwrap()
        .iter()
        .all(|configured| *configured));
}

#[tokio::test(flavor = "multi_thread")]
async fn removing_both_keys_pushes_empty_keys_and_closes_the_daemon_gate() {
    let api = fake_api(vec![]).await;
    let dir = tempfile::tempdir().unwrap();
    let state = oss_state(dir.path());
    state
        .apply_patch(patch(
            serde_json::json!({"geminiApiKey": "g", "openrouterApiKey": "o"}),
        ))
        .unwrap();
    state
        .apply_patch(patch(
            serde_json::json!({"geminiApiKey": null, "openrouterApiKey": null}),
        ))
        .unwrap();
    let daemon_calls = Arc::new(Mutex::new(Vec::new()));
    let calls = daemon_calls.clone();
    sync_with(&state, Some(&base(api.port)), move |c| {
        calls.lock().unwrap().push(c)
    })
    .await;
    assert_eq!(
        api.seen.lock().unwrap()[0].body,
        serde_json::json!({"gemini_api_key": "", "openrouter_api_key": ""})
    );
    assert_eq!(*daemon_calls.lock().unwrap(), vec![false]);
}

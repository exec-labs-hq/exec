//! Dictation capability follows the effective provider and its last acknowledged sync.

use serde_json::json;

use super::api_sync::sync_with;
use super::sync_test_support::fake_api;
use super::{DictationReadiness, OssState};

#[test]
fn dictation_can_use_openrouter_without_enabling_live_voice() {
    use tauri::Manager;

    let dir = tempfile::tempdir().unwrap();
    let app = tauri::test::mock_app();
    let state = OssState::open_with_env(dir.path(), true, |key| {
        (key == "OPENROUTER_API_KEY").then(|| "sk-or-v1-test".into())
    });
    app.manage(state.clone());

    assert!(super::is_gemini_unconfigured(app.handle()));
    assert!(!super::is_openrouter_unconfigured(app.handle()));
    assert_eq!(
        super::dictation_readiness(app.handle()),
        DictationReadiness::Syncing
    );
    assert!(state.status().dictation_syncing);
    state
        .availability
        .acknowledge_dictation_sync(state.revision());
    assert!(!state.status().dictation_syncing);
    assert_eq!(
        super::dictation_readiness(app.handle()),
        DictationReadiness::Ready(state.revision())
    );
    assert!(super::is_gemini_unconfigured(app.handle()));

    let managed = tauri::test::mock_app();
    managed.manage(OssState::open_with_env(dir.path(), false, |_| None));
    assert_eq!(
        super::dictation_readiness(managed.handle()),
        DictationReadiness::Ready(0)
    );
    assert!(!super::is_gemini_unconfigured(managed.handle()));
}

#[test]
fn only_effective_dictation_key_changes_invalidate_the_route() {
    let dir = tempfile::tempdir().unwrap();
    let state = OssState::open_with_env(dir.path(), true, |key| match key {
        "GEMINI_API_KEY" => Some("same-key".into()),
        "OPENROUTER_API_KEY" => Some("other-key".into()),
        _ => None,
    });
    let first = state.revision();
    state.availability.acknowledge_dictation_sync(first);
    let patch = |body| {
        state
            .apply_patch(serde_json::from_value(body).unwrap())
            .unwrap()
    };
    let readiness = || state.availability.dictation_readiness();

    assert!(
        !patch(serde_json::json!({"openrouterApiKey": "same-key"})).dictation_credential_changed
    );
    assert_eq!(
        readiness(),
        DictationReadiness::Ready(first),
        "Gemini still owns dictation"
    );
    assert!(patch(serde_json::json!({"geminiApiKey": null})).dictation_credential_changed);
    assert_eq!(
        readiness(),
        DictationReadiness::Syncing,
        "the provider changed even with equal key text"
    );
    let older = state.revision();
    assert!(patch(serde_json::json!({"openrouterApiKey": "rotated"})).dictation_credential_changed);
    state.availability.acknowledge_dictation_sync(older);
    assert_eq!(readiness(), DictationReadiness::Syncing);
    state
        .availability
        .acknowledge_dictation_sync(state.revision());
    assert_eq!(readiness(), DictationReadiness::Ready(state.revision()));
    assert!(patch(serde_json::json!({"openrouterApiKey": null})).dictation_credential_changed);
    assert_eq!(readiness(), DictationReadiness::Unconfigured);
}

#[tokio::test]
async fn dictation_stays_blocked_after_a_failed_push_and_recovers_on_acknowledgement() {
    let api = fake_api(vec![400, 200]).await;
    let dir = tempfile::tempdir().unwrap();
    let state = OssState::open_with_env(dir.path(), true, |_| None);
    state
        .apply_patch(serde_json::from_value(json!({"openrouterApiKey": "router-only"})).unwrap())
        .unwrap();

    let url = format!("http://127.0.0.1:{}", api.port);
    sync_with(&state, Some(&url), |_| {}).await;
    assert_eq!(
        state.availability.dictation_readiness(),
        DictationReadiness::Syncing
    );
    sync_with(&state, Some(&url), |_| {}).await;
    assert_eq!(
        state.availability.dictation_readiness(),
        DictationReadiness::Ready(state.revision())
    );
    assert_eq!(api.seen.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn push_rereads_server_revision_when_an_older_put_loses_the_race() {
    let api = fake_api(vec![412, 200]).await;
    let dir = tempfile::tempdir().unwrap();
    let state = OssState::open_with_env(dir.path(), true, |_| None);
    state
        .apply_patch(serde_json::from_value(json!({"openrouterApiKey": "router-only"})).unwrap())
        .unwrap();
    let url = format!("http://127.0.0.1:{}", api.port);
    sync_with(&state, Some(&url), |_| {}).await;
    let attempts = api.seen.lock().unwrap();
    assert_eq!(attempts.len(), 2);
    assert_eq!(attempts[0].if_match, "\"test-revision-1\"");
    assert_eq!(attempts[1].if_match, "\"test-revision-2\"");
    assert_eq!(attempts[0].body, attempts[1].body);
    assert_eq!(
        state.availability.dictation_readiness(),
        DictationReadiness::Ready(state.revision())
    );
}

#[test]
fn a_background_sync_that_clears_the_pending_flag_tells_the_window() {
    use tauri::Listener;

    let dir = tempfile::tempdir().unwrap();
    let app = tauri::test::mock_app();
    let state = OssState::open_with_env(dir.path(), true, |key| {
        (key == "OPENROUTER_API_KEY").then(|| "sk-or-v1-test".into())
    });
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    app.listen(super::EV_OSS_PROVIDERS_CHANGED, move |event| {
        let _ = tx.send(event.payload().to_owned());
    });

    // Still pending: nothing changed for the window, so it hears nothing.
    super::api_sync::announce_if_cleared(app.handle(), &state, true);
    assert!(rx.try_recv().is_err());

    state
        .availability
        .acknowledge_dictation_sync(state.revision());
    // Nothing was pending when this sync began, so there is nothing to announce.
    super::api_sync::announce_if_cleared(app.handle(), &state, false);
    assert!(rx.try_recv().is_err());

    super::api_sync::announce_if_cleared(app.handle(), &state, true);
    let payload = rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap();
    assert!(payload.contains("\"dictationSyncing\":false"), "{payload}");
}

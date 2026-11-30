use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime};
use tauri::webview::InvokeRequest;
use tauri::{ipc::CallbackFn, Manager, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::oneshot;

use super::dictation::OnboardingDictationGesture;
use super::{
    check_start_gate, refuse, run_dictation_gesture, run_voice_start_gesture, BoundedPracticeImage,
    OnboardingGestureResult, OnboardingVoiceGesture, OnboardingVoiceState, Start,
};
use crate::voice_settings::{VoicePreferences, VoiceSettingsState};
use crate::BridgeSlot;

struct OnboardingFixture {
    _app: tauri::App<MockRuntime>,
    console: WebviewWindow<MockRuntime>,
}

fn ipc_fixture(name: &str) -> OnboardingFixture {
    let root = std::env::temp_dir().join(format!(
        "exec-onboarding-test-{name}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![
            crate::voice_input::onboarding::onboarding_dictation_gesture,
            crate::voice_input::onboarding::onboarding_voice_gesture
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    app.manage(Arc::new(BridgeSlot::new()));
    app.manage(Arc::new(VoiceSettingsState::open(&root)));
    app.manage(OnboardingVoiceState::default());
    let console = WebviewWindowBuilder::new(&app, "console", Default::default())
        .build()
        .unwrap();
    OnboardingFixture { _app: app, console }
}

fn ipc_call(window: &WebviewWindow<MockRuntime>, cmd: &str, body: Value) -> Result<Value, Value> {
    get_ipc_response(
        window,
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: body.into(),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.to_string(),
        },
    )
    .map(|body| body.deserialize::<Value>().unwrap())
}

#[tokio::test]
async fn superseded_handsfree_lock_returns_refused_and_prior_ptt_up_does_not_wedge_chord() {
    let state = Arc::new(OnboardingVoiceState::default());

    // 1. Superseded HandsfreeLock (by End/Leave while gate is in flight) must return accepted: false!
    let (gate_tx, gate_rx) =
        oneshot::channel::<Result<VoicePreferences, OnboardingGestureResult>>();
    let state_task = state.clone();
    let handle = tokio::spawn(async move {
        run_voice_start_gesture(
            &state_task,
            OnboardingVoiceGesture::HandsfreeLock,
            || async move { gate_rx.await.unwrap() },
            |_, state, token| {
                state.start(token, true, || true, |_| panic!("superseded must not send"))
            },
        )
        .await
    });
    tokio::task::yield_now().await;
    state.clear_call();
    gate_tx.send(Ok(VoicePreferences::default())).unwrap();
    let cancelled = handle.await.unwrap();
    assert_eq!(cancelled, OnboardingGestureResult::refused("unavailable"));

    // 2. Prior hold's PttUp arriving while a new HandsfreeLock awaits gate MUST NOT cancel HandsfreeLock!
    let hold_start = run_voice_start_gesture(
        &state,
        OnboardingVoiceGesture::PttDown,
        || async { Ok(VoicePreferences::default()) },
        |_, state, token| state.start(token, false, || true, |kind| kind == Start::Hold),
    )
    .await;
    assert_eq!(hold_start, OnboardingGestureResult::ok());

    let (chord_tx, chord_rx) =
        oneshot::channel::<Result<VoicePreferences, OnboardingGestureResult>>();
    let state_chord = state.clone();
    let chord_handle = tokio::spawn(async move {
        run_voice_start_gesture(
            &state_chord,
            OnboardingVoiceGesture::HandsfreeLock,
            || async move { chord_rx.await.unwrap() },
            |_, state, token| state.start(token, true, || true, |kind| kind == Start::HandsFree),
        )
        .await
    });
    tokio::task::yield_now().await;
    assert_eq!(state.finish_hold(|| "released"), Some("released"));
    chord_tx.send(Ok(VoicePreferences::default())).unwrap();
    let locked = chord_handle.await.unwrap();
    assert_eq!(
        locked,
        OnboardingGestureResult::ok(),
        "prior hold release must not wedge a newer handsfree_lock chord"
    );

    // 3. Duplicate HandsfreeLock while already locked must never report a no-op as accepted: true!
    let dup = run_voice_start_gesture(
        &state,
        OnboardingVoiceGesture::HandsfreeLock,
        || async { Ok(VoicePreferences::default()) },
        |_, state, token| state.start(token, true, || true, |_| true),
    )
    .await;
    assert_eq!(dup, OnboardingGestureResult::refused("unavailable"));
}

#[tokio::test]
async fn quick_dictation_down_up_during_gate_check_does_not_open_microphone() {
    let state = Arc::new(OnboardingVoiceState::default());
    let dispatched = Arc::new(Mutex::new(Vec::new()));
    let (gate_tx, gate_rx) =
        oneshot::channel::<Result<VoicePreferences, OnboardingGestureResult>>();

    let state_down = state.clone();
    let dispatched_down = dispatched.clone();
    let down_task = tokio::spawn(async move {
        run_dictation_gesture(
            &state_down,
            OnboardingDictationGesture::Down,
            || async move { gate_rx.await.unwrap() },
            move |g| {
                dispatched_down.lock().unwrap().push(g);
                true
            },
        )
        .await
    });
    tokio::task::yield_now().await;

    let dispatched_up = dispatched.clone();
    let up_res = run_dictation_gesture(
        &state,
        OnboardingDictationGesture::Up,
        || async { unreachable!() },
        move |g| {
            dispatched_up.lock().unwrap().push(g);
            true
        },
    )
    .await;
    assert_eq!(up_res, OnboardingGestureResult::ok());

    gate_tx.send(Ok(VoicePreferences::default())).unwrap();
    let down_res = down_task.await.unwrap();
    assert_eq!(down_res, OnboardingGestureResult::refused("unavailable"));
    assert_eq!(
        *dispatched.lock().unwrap(),
        vec![OnboardingDictationGesture::Up],
        "superseded Down must never send Event::KeyDown after Up"
    );
}

#[test]
fn oversized_practice_image_is_rejected_at_deserialize_boundary() {
    let oversized_json = format!(r#""{}""#, "A".repeat(64_001));
    assert!(serde_json::from_str::<BoundedPracticeImage>(&oversized_json).is_err());

    let f = ipc_fixture("oversized");
    let valid = ipc_call(
        &f.console,
        "onboarding_voice_gesture",
        json!({ "gesture": "ptt_up", "screen_image": "/9j/2Q==" }),
    );
    assert!(
        valid.is_ok(),
        "small valid base64 JPEG should deserialize: {valid:?}"
    );

    let rejected = ipc_call(
        &f.console,
        "onboarding_voice_gesture",
        json!({ "gesture": "ptt_up", "screen_image": "A".repeat(64_001) }),
    );
    assert!(
        rejected.is_err(),
        ">64_000-char screen_image must fail custom Deserialize before entering command: {rejected:?}"
    );
}

#[test]
fn refused_gestures_emit_structured_onboarding_warning_without_leaking_payload() {
    let f = ipc_fixture("logs");
    let app = f._app.handle().clone();
    let settings = f._app.state::<Arc<VoiceSettingsState>>().inner().clone();
    let state = OnboardingVoiceState::default();
    let secret_sentinel = format!(r#""SECRET_IMAGE_PAYLOAD_{}""#, "B".repeat(64_010));
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();

    let lines = exec_runtime_logging::capture_json_lines("test", || {
        tracing::callsite::rebuild_interest_cache();
        let signed_out = rt.block_on(run_dictation_gesture(
            &state,
            OnboardingDictationGesture::Down,
            || check_start_gate(&app, &settings, true, OnboardingDictationGesture::Down),
            |_| true,
        ));
        assert_eq!(signed_out, OnboardingGestureResult::refused("signed_out"));

        assert!(serde_json::from_str::<BoundedPracticeImage>(&secret_sentinel).is_err());
        let _ = refuse(OnboardingVoiceGesture::PttDown, "unavailable", "superseded");
    });
    let raw = serde_json::to_string(&lines).unwrap();
    assert!(
        !raw.contains("SECRET_IMAGE_PAYLOAD"),
        "structured refusal logs must never contain image or transcript payload text"
    );
    let reasons: Vec<&str> = lines
        .iter()
        .filter(|line| {
            line["component"] == "onboarding"
                && line["level"] == "WARN"
                && line["msg"] == "onboarding gesture refused"
        })
        .filter_map(|line| line["reason"].as_str())
        .collect();
    assert_eq!(reasons, vec!["signed_out", "invalid_image", "superseded"]);
}

use super::*;
use crate::voice_cues::{capture_cues, VoiceCue};

#[test]
fn double_end_plays_once_for_the_calls_end_transition() {
    let mut inner = Inner::default();
    inner.call_started("call".into());
    let cues = capture_cues(|| {
        inner.call_command(&host::end_call(), WriteAcceptance::Accepted, false);
        inner.call_command(&host::end_call(), WriteAcceptance::Accepted, false);
    });
    assert!(cues.is_empty(), "End presses wait for the actual call end");
    let cues = capture_cues(|| {
        inner.call_ended("call", "stopped");
        inner.call_ended("call", "stopped");
        inner.call_command(&host::end_call(), WriteAcceptance::Accepted, false);
        inner.call_ended("call", "stopped");
    });
    assert_eq!(cues, [VoiceCue::End]);
}

#[test]
fn hands_free_toggle_off_plays_the_end_cue() {
    let mut inner = Inner::default();
    inner.call_started("call".into());
    assert!(capture_cues(|| inner.call_command(
        &host::handsfree_toggle(),
        WriteAcceptance::Accepted,
        true
    ))
    .is_empty());
    assert_eq!(
        capture_cues(|| inner.call_ended("call", "stopped")),
        [VoiceCue::End]
    );
}

#[test]
fn lifecycle_changes_and_unsuccessful_hangups_are_silent() {
    let mut idle = Inner::default();
    idle.call_command(&host::end_call(), WriteAcceptance::Accepted, false);
    assert!(capture_cues(|| idle.call_ended("unknown", "stopped")).is_empty());
    for message in [
        host::shutdown(),
        host::bind_conversation(None, None, None, true),
        host::unbind_conversation("chat".into()),
    ] {
        let mut inner = Inner::default();
        inner.call_started("call".into());
        inner.call_command(&host::end_call(), WriteAcceptance::Accepted, false);
        inner.call_command(&message, WriteAcceptance::Accepted, false);
        assert!(capture_cues(|| inner.call_ended("call", "stopped")).is_empty());
    }
    for (accepted, reason) in [
        (WriteAcceptance::Rejected, "stopped"),
        (WriteAcceptance::Accepted, "error"),
    ] {
        let mut inner = Inner::default();
        inner.call_started("call".into());
        inner.call_command(&host::end_call(), accepted, false);
        assert!(capture_cues(|| inner.call_ended("call", reason)).is_empty());
    }
}

#[test]
fn an_old_call_end_cannot_consume_a_new_calls_goodbye() {
    let mut inner = Inner::default();
    inner.call_started("old".into());
    inner.call_started("new".into());
    inner.call_command(&host::end_call(), WriteAcceptance::Accepted, false);
    assert!(capture_cues(|| inner.call_ended("old", "stopped")).is_empty());
    assert_eq!(
        capture_cues(|| inner.call_ended("new", "stopped")),
        [VoiceCue::End]
    );
}

#[test]
fn enabling_hands_free_does_not_request_a_goodbye() {
    let mut inner = Inner::default();
    inner.call_started("call".into());
    inner.call_command(&host::handsfree_toggle(), WriteAcceptance::Accepted, false);
    assert!(capture_cues(|| inner.call_ended("call", "stopped")).is_empty());
}

#[test]
fn spoken_call_ptt_cues_only_on_wake_from_idle_and_stays_silent_when_talking_back() {
    let mut inner = Inner::default();
    inner.call_command(
        &host::bind_conversation(Some("chat-1".into()), None, None, true),
        WriteAcceptance::Accepted,
        false,
    );

    // Waking a spoken call from Idle plays Start once, and releasing PTT hands the floor silently.
    assert_eq!(
        capture_cues(|| inner.ptt_start_cue(SessionState::Idle, None)),
        [VoiceCue::Start]
    );
    assert!(capture_cues(|| inner.ptt_stop_cue(Some(Mode::PushToTalk))).is_empty());

    // Once the call is live, talking back over or between replies plays neither Start nor Stop.
    inner.call_started("call-1".into());
    for state in [
        SessionState::OnCall,
        SessionState::Speaking,
        SessionState::Thinking,
        SessionState::Acting,
    ] {
        assert!(
            capture_cues(|| {
                inner.ptt_start_cue(state, None);
                inner.ptt_stop_cue(Some(Mode::PushToTalk));
            })
            .is_empty(),
            "expected silence when talking back in {state:?}"
        );
    }

    // Unbinding an unrelated background tab must not downgrade the bound spoken call to dictation.
    inner.call_ended("call-1", "rollover");
    inner.call_command(
        &host::unbind_conversation("other-chat".into()),
        WriteAcceptance::Accepted,
        false,
    );
    assert!(capture_cues(|| inner.ptt_stop_cue(Some(Mode::PushToTalk))).is_empty());
}

#[test]
fn dictation_without_spoken_replies_keeps_start_and_stop_boundaries() {
    let mut inner = Inner::default();
    inner.call_command(
        &host::bind_conversation(Some("chat-1".into()), None, None, false),
        WriteAcceptance::Accepted,
        false,
    );
    assert_eq!(
        capture_cues(|| {
            inner.ptt_start_cue(SessionState::Idle, None);
            inner.ptt_stop_cue(Some(Mode::PushToTalk));
        }),
        [VoiceCue::Start, VoiceCue::Stop]
    );

    // Hands-free and muted dictation release never emit duplicate PTT cues.
    assert!(capture_cues(|| {
        inner.ptt_start_cue(SessionState::Idle, Some(Mode::HandsFree));
        inner.ptt_stop_cue(Some(Mode::HandsFree));
    })
    .is_empty());
    inner.muted = true;
    assert!(capture_cues(|| inner.ptt_stop_cue(Some(Mode::PushToTalk))).is_empty());
}

#[test]
fn dictation_press_with_call_id_and_ptt_capture_is_not_a_live_call() {
    let mut inner = Inner::default();
    inner.call_command(
        &host::bind_conversation(Some("chat-1".into()), None, None, false),
        WriteAcceptance::Accepted,
        false,
    );
    inner.call_started("dictation-session-1".into());
    assert!(!inner.has_live_call(SessionState::PttCapture));
    assert!(!inner.has_live_call(SessionState::PttArming));
    assert!(!inner.has_live_call(SessionState::Idle));

    // Enabling spoken replies clears the dictation session id; a live call begins once PTT or dial starts.
    inner.call_command(
        &host::set_spoken_replies(true),
        WriteAcceptance::Accepted,
        false,
    );
    assert!(!inner.has_live_call(SessionState::Idle));
    assert!(inner.has_live_call(SessionState::PttCapture));
    inner.call_started("live-call-1".into());
    assert!(inner.has_live_call(SessionState::OnCall));

    // Turning spoken replies off immediately stops treating the binding as a live call.
    inner.call_command(
        &host::set_spoken_replies(false),
        WriteAcceptance::Accepted,
        false,
    );
    assert!(!inner.has_live_call(SessionState::PttCapture));
}

#[test]
fn end_and_auth_changes_cancel_ink_but_entering_handsfree_keeps_it() {
    for cmd in [
        host::auth_cleared(),
        host::end_call(),
        host::shutdown(),
        host::toggle_capture(),
        host::handsfree_stop(),
        host::set_spoken_replies(false),
        host::bind_conversation(Some("chat-1".into()), None, None, false),
    ] {
        assert!(
            call_end::cancels_ink_on_command(&cmd, false),
            "expected ink cancel for {:?}",
            cmd.safe_label()
        );
    }
    assert!(call_end::cancels_ink_on_command(
        &host::handsfree_toggle(),
        true
    ));
    for cmd in [
        host::ptt_start(),
        host::handsfree_toggle(),
        host::handsfree_start(),
        host::set_spoken_replies(true),
        host::bind_conversation(Some("chat-1".into()), None, None, true),
    ] {
        assert!(!call_end::cancels_ink_on_command(&cmd, false));
    }
    assert!(call_end::cancels_ink_on_snapshot(SessionState::Idle));
    assert!(call_end::cancels_ink_on_snapshot(SessionState::Error));
    assert!(!call_end::cancels_ink_on_snapshot(
        SessionState::HandsfreeLocked
    ));
    assert!(!call_end::cancels_ink_on_snapshot(SessionState::PttCapture));
}

#[test]
fn snoozed_handsfree_toggle_blocks_start_but_allows_hangup() {
    assert!(!call_end::should_send_handsfree_toggle(false, || true));
    assert!(call_end::should_send_handsfree_toggle(false, || false));
    assert!(call_end::should_send_handsfree_toggle(true, || {
        panic!("active hands-free hangup must not consult snooze gate")
    }));
}

#[test]
fn clear_call_surfaces_resets_onboarding_voice_state_after_host_hangup_or_auto_lock() {
    use crate::voice_input::onboarding::{OnboardingVoiceState, StartVerdict};
    use tauri::test::{mock_builder, mock_context, noop_assets};
    use tauri::Manager;

    let app = mock_builder().build(mock_context(noop_assets())).unwrap();
    app.manage(OnboardingVoiceState::default());
    let state = app.state::<OnboardingVoiceState>();

    // 1. After HandsfreeLock + host call end:
    let token = state.reserve_start();
    assert_eq!(
        state.start(token, true, || true, |_| true),
        StartVerdict::Started
    );
    call_end::clear_call_surfaces(app.handle(), || {});
    let next = state.reserve_start();
    assert_eq!(
        state.start(next, false, || true, |_| true),
        StartVerdict::Started,
        "the very next onboarding press after host-driven call end must start cleanly"
    );

    // 2. After 10s auto-lock hold (holding = true, no PttUp sent) + host call end:
    call_end::clear_call_surfaces(app.handle(), || {});
    let after_auto_lock = state.reserve_start();
    assert_eq!(
        state.start(after_auto_lock, false, || true, |_| true),
        StartVerdict::Started,
        "first press after host-ended 10s hold must start cleanly"
    );
}

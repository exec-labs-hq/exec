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

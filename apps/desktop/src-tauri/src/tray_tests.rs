use super::*;

fn view(state: SessionState, mode: Option<Mode>, live_call: bool) -> VoiceMenu {
    VoiceMenu::from_session(
        &AppState {
            state,
            mode,
            session_id: None,
        },
        live_call,
    )
}

#[test]
fn tray_voice_labels_describe_the_exact_available_action() {
    let idle = view(SessionState::Idle, None, false);
    assert_eq!(
        idle.actions()
            .iter()
            .map(|(action, active)| (action.label(), *active))
            .collect::<Vec<_>>(),
        [("Voice Message", true), ("Live Voice", true)]
    );
    let recording = view(SessionState::PttCapture, Some(Mode::PushToTalk), false);
    assert_eq!(recording.actions()[0], (Action::Send, true));
    assert_eq!(Action::Send.label(), "Send Message");
    assert!(!recording.allows(Action::Record));
    for state in [
        SessionState::HandsfreeLocked,
        SessionState::OnCall,
        SessionState::Thinking,
        SessionState::Speaking,
    ] {
        let call = view(state, Some(Mode::HandsFree), true);
        assert_eq!(call.actions()[1], (Action::EndCall, true));
        assert!(!call.allows(Action::StartCall));
    }
    assert_eq!(Action::EndCall.label(), "End Live Voice");
}

#[test]
fn stale_menu_actions_are_refused_after_a_state_change() {
    let idle = view(SessionState::Idle, None, false);
    assert!(!idle.allows(Action::EndCall));
    assert!(!idle.allows(Action::Send));
    let finishing = view(SessionState::Thinking, Some(Mode::PushToTalk), false);
    assert!(finishing.actions().iter().all(|(_, enabled)| !enabled));
    let failed = view(SessionState::Error, None, false);
    assert!(failed.allows(Action::Retry));
    assert!(!failed.allows(Action::Record));
    assert!(view(SessionState::Error, Some(Mode::HandsFree), true).allows(Action::EndCall));
}

#[test]
fn voice_boot_and_failure_expose_only_starting_or_retry() {
    assert_eq!(
        VoiceMenu::without_bridge(true).actions(),
        &[(Action::Starting, false)]
    );
    assert_eq!(Action::Starting.label(), "Starting Voice…");
    assert_eq!(
        VoiceMenu::without_bridge(false).actions(),
        &[(Action::Retry, true)]
    );
    assert_eq!(Action::Retry.label(), "Retry Voice");
    assert!(!VoiceMenu::Ready.allows(Action::Retry));
}

#[test]
fn locked_voice_omits_tray_voice_items_until_unlocked() {
    let ready = view(SessionState::Idle, None, false);
    assert_eq!(unlocked_voice_menu(false, ready), None);
    assert_eq!(unlocked_voice_menu(true, ready), Some(VoiceMenu::Ready));
}

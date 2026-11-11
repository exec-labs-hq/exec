use super::*;

const BASE: &str = r#""sessionState":"listening","muted":false,"destination":"Tasks""#;

#[test]
fn places_are_optional_round_trip_and_are_checked_with_the_state() {
    let old: CompanionState = serde_json::from_str(&format!("{{{BASE}}}")).unwrap();
    assert!(old.choices.is_empty() && old.selected.is_none());
    let value = serde_json::to_value(&old).unwrap();
    assert!(value.get("choices").is_none() && value.get("selected").is_none());
    let raw = format!(
        r#"{{{BASE},"choices":[{{"id":"tasks","name":"Tasks"}},{{"id":"project:1","name":"Vox"}}],"selected":"project:1"}}"#
    );
    let with: CompanionState = serde_json::from_str(&raw).unwrap();
    assert!(with.validate().is_ok());
    assert_eq!(
        serde_json::to_value(&with).unwrap()["selected"],
        "project:1"
    );
    let unlisted = CompanionState {
        selected: Some("project:2".into()),
        ..with
    };
    assert!(unlisted.validate().is_err());
}

#[test]
fn an_open_menu_does_not_change_where_the_pill_is_remembered() {
    let store = CompanionStore::default();
    store.set_menu(240, 240);
    assert!(store.menu_open());
    // The window's top is 240 above the pill's, so the pill is 240 lower than the window.
    store.remember_position((300, 100));
    assert_eq!(store.position(), Some((300, 340)));
    store.set_menu(240, 0);
    store.remember_position((300, 100));
    assert_eq!(store.position(), Some((300, 100)));
    store.set_menu(0, 0);
    assert!(!store.menu_open());
}

#[test]
fn models_and_effort_are_optional_round_trip_and_are_checked_with_the_state() {
    let old: CompanionState = serde_json::from_str(&format!("{{{BASE}}}")).unwrap();
    assert!(old.models.is_empty() && old.model.is_none() && old.effort.is_none());
    let value = serde_json::to_value(&old).unwrap();
    assert!(["models", "model", "effort"]
        .iter()
        .all(|key| value.get(key).is_none()));
    let raw = format!(
        r#"{{{BASE},"models":[{{"id":"m1","name":"Sonnet","efforts":[{{"id":"low","name":"Low"}},{{"id":"high","name":"High"}}]}}],"model":"m1","effort":"high"}}"#
    );
    let with: CompanionState = serde_json::from_str(&raw).unwrap();
    assert!(with.validate().is_ok());
    assert_eq!(serde_json::to_value(&with).unwrap()["effort"], "high");
    let wrong = CompanionState {
        effort: Some("max".into()),
        ..with
    };
    assert!(wrong.validate().is_err());
}

#[test]
fn only_what_the_console_offered_can_be_picked_and_effort_only_for_the_current_model() {
    let raw = format!(
        r#"{{{BASE},"choices":[{{"id":"tasks","name":"Tasks"}}],"selected":"tasks","agents":[{{"id":"h","name":"H"}},{{"id":"g","name":"G"}}],"agent":{{"harnessId":"h","harnessName":"H"}},"models":[{{"id":"m1","name":"A","efforts":[{{"id":"low","name":"Low"}}]}},{{"id":"m2","name":"B","efforts":[{{"id":"max","name":"Max"}}]}}],"model":"m1","effort":"low"}}"#
    );
    let state: CompanionState = serde_json::from_str(&raw).unwrap();
    assert!(state.offers(ChoiceKind::Place, "tasks"));
    assert!(!state.offers(ChoiceKind::Place, "m1"));
    assert!(state.offers(ChoiceKind::Agent, "g"));
    assert!(!state.offers(ChoiceKind::Agent, "m1"));
    assert!(!state.offers(ChoiceKind::Model, "g"));
    assert!(state.offers(ChoiceKind::Model, "m2"));
    assert!(!state.offers(ChoiceKind::Model, "tasks"));
    assert!(state.offers(ChoiceKind::Effort, "low"));
    assert!(!state.offers(ChoiceKind::Effort, "max"));
    let none = CompanionState {
        model: None,
        ..state
    };
    assert!(!none.offers(ChoiceKind::Effort, "low"));
    assert_eq!(
        serde_json::to_string(&ChoiceKind::Effort).unwrap(),
        "\"effort\""
    );
    assert_eq!(
        serde_json::to_string(&ChoiceKind::Agent).unwrap(),
        "\"agent\""
    );
    assert!(serde_json::from_str::<ChoiceKind>("\"group\"").is_err());
}

#[test]
fn agents_are_optional_and_the_current_one_must_be_among_them() {
    let old: CompanionState = serde_json::from_str(&format!("{{{BASE}}}")).unwrap();
    assert!(old.agents.is_empty());
    assert!(serde_json::to_value(&old).unwrap().get("agents").is_none());
    let identity = r#""agent":{"harnessId":"h","harnessName":"H"}"#;
    // No agents offered: a resolved agent is only displayed, which is always allowed.
    let shown: CompanionState = serde_json::from_str(&format!("{{{BASE},{identity}}}")).unwrap();
    assert!(shown.validate().is_ok());
    let listed = format!(
        r#"{{{BASE},{identity},"agents":[{{"id":"h","name":"H"}},{{"id":"g","name":"G"}}]}}"#
    );
    assert!(serde_json::from_str::<CompanionState>(&listed)
        .unwrap()
        .validate()
        .is_ok());
    let missing = format!(r#"{{{BASE},{identity},"agents":[{{"id":"g","name":"G"}}]}}"#);
    assert!(serde_json::from_str::<CompanionState>(&missing)
        .unwrap()
        .validate()
        .is_err());
    let repeated =
        format!(r#"{{{BASE},"agents":[{{"id":"g","name":"G"}},{{"id":"g","name":"G"}}]}}"#);
    assert!(serde_json::from_str::<CompanionState>(&repeated)
        .unwrap()
        .validate()
        .is_err());
}

#[test]
fn a_hide_waiting_out_its_fade_is_overtaken_by_a_later_show_or_hide() {
    let store = CompanionStore::default();
    let hide = store.next_shown();
    assert_eq!(store.latest_shown(), hide);
    // The call comes back before the fade ends: the pending hide is no longer the latest.
    let show = store.next_shown();
    assert_ne!(store.latest_shown(), hide);
    assert_eq!(store.latest_shown(), show);
}

#[test]
fn each_menu_resize_ends_the_click_watcher_of_the_one_before() {
    let store = CompanionStore::default();
    let first = store.next_menu();
    assert_eq!(store.latest_menu(), first);
    let second = store.next_menu();
    assert_ne!(store.latest_menu(), first);
    assert_eq!(store.latest_menu(), second);
}

#[test]
fn the_room_a_menu_has_taken_is_remembered_so_the_next_resize_can_keep_the_pill_still() {
    let store = CompanionStore::default();
    assert_eq!(store.menu_extra(), 0);
    store.set_menu(200, 200);
    assert_eq!((store.menu_extra(), store.menu_offset()), (200, 200));
    store.set_menu(0, 0);
    assert_eq!((store.menu_extra(), store.menu_offset()), (0, 0));
}

use super::*;

fn bot(n: usize) -> PlaceChoice {
    PlaceChoice {
        id: format!("personal:{n}"),
        name: format!("Bot {n}"),
        kind: Some(DestinationKind::Bot),
        appearance: Some("teal".into()),
    }
}

#[test]
fn destinations_have_their_own_bound_without_expanding_agent_choices() {
    let places: Vec<_> = (0..MAX_DESTINATIONS).map(bot).collect();
    assert!(validate(&places, Some("personal:47")).is_ok());
    let mut overflow = places;
    overflow.push(bot(48));
    assert!(validate(&overflow, None).is_err());
    assert_eq!(super::super::choices::MAX_CHOICES, 32);
}

#[test]
fn typed_marks_cannot_disguise_other_destinations_or_carry_arbitrary_styles() {
    let mut choice = bot(1);
    choice.kind = Some(DestinationKind::Project);
    assert!(validate(&[choice], None).is_err());
    assert!(serde_json::from_str::<PlaceChoice>(
        r#"{"id":"personal:1","name":"Bot","kind":"unknown"}"#
    )
    .is_err());
    for appearance in ["url(evil)", "pill", "pill-neon", "pill-blue-blue", "-blue"] {
        let mut styled = bot(1);
        styled.appearance = Some(appearance.into());
        assert!(validate(&[styled], None).is_err(), "{appearance}");
    }
}

#[test]
fn bots_may_carry_legacy_or_shape_and_color_presets() {
    for appearance in ["teal", "pill-blue", "scoop-graphite"] {
        let mut choice = bot(1);
        choice.appearance = Some(appearance.into());
        assert!(validate(&[choice], None).is_ok(), "{appearance}");
    }
    let mut pill_blue = bot(1);
    pill_blue.appearance = Some("pill-blue".into());
    let encoded = serde_json::to_string(&pill_blue).unwrap();
    let decoded: PlaceChoice = serde_json::from_str(&encoded).unwrap();
    assert_eq!(decoded, pill_blue);
    assert!(validate(&[decoded], Some("personal:1")).is_ok());

    let mut project = bot(1);
    project.id = "project:1".into();
    project.kind = Some(DestinationKind::Project);
    assert!(validate(&[project], None).is_err());
}

#[test]
fn legacy_places_are_accepted_but_missing_selected_and_duplicate_ids_are_refused() {
    let old: PlaceChoice = serde_json::from_str(r#"{"id":"tasks","name":"Tasks"}"#).unwrap();
    assert!(validate(&[old], Some("tasks")).is_ok());
    assert!(validate(&[bot(1)], Some("personal:2")).is_err());
    assert!(validate(&[bot(1), bot(1)], None).is_err());
}

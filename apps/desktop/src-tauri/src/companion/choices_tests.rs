use super::*;

fn choice(id: &str, name: &str) -> DestinationChoice {
    DestinationChoice {
        id: id.into(),
        name: name.into(),
    }
}

#[test]
fn no_list_and_nothing_selected_means_no_picker() {
    assert!(validate(&[], None).is_ok());
}

#[test]
fn a_listed_current_place_is_accepted() {
    let list = [choice("tasks", "Tasks"), choice("project:1", "Vox")];
    assert!(validate(&list, Some("project:1")).is_ok());
    assert!(validate(&list, None).is_ok());
}

#[test]
fn a_current_place_that_is_not_listed_is_refused() {
    assert!(validate(&[choice("tasks", "Tasks")], Some("project:1")).is_err());
    assert!(validate(&[], Some("tasks")).is_err());
}

#[test]
fn ids_and_names_must_be_short_plain_text() {
    for bad in [
        choice("", "Tasks"),
        choice("tasks", "  "),
        choice("tasks", &"a".repeat(81)),
        choice("tasks", "two\nlines"),
        choice("ta\0sks", "Tasks"),
    ] {
        assert!(validate(&[bad], None).is_err());
    }
    assert!(validate(&[choice("tasks", &"a".repeat(80))], None).is_ok());
}

#[test]
fn a_repeated_id_is_refused_because_a_pick_would_be_ambiguous() {
    let list = [choice("project:1", "Vox"), choice("project:1", "Other")];
    assert!(validate(&list, None).is_err());
}

#[test]
fn the_list_is_bounded() {
    let many = |count: usize| -> Vec<DestinationChoice> {
        (0..count)
            .map(|n| choice(&format!("p{n}"), "Project"))
            .collect()
    };
    assert!(validate(&many(MAX_CHOICES), None).is_ok());
    assert!(validate(&many(MAX_CHOICES + 1), None).is_err());
}

#[test]
fn unknown_fields_are_refused_on_the_wire() {
    assert!(serde_json::from_str::<DestinationChoice>(r#"{"id":"a","name":"b","x":1}"#).is_err());
}

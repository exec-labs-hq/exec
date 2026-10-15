use super::*;

const OWNER: &str = "person:authenticated-account";
const CLIENT: &str = "canvas-client";

#[test]
fn renderer_person_hint_is_replaced_with_the_authenticated_owner() {
    let value =
        person_origin(OWNER, CLIENT, &json!({"actor":"person:ui", "label":"Move"})).unwrap();
    assert_eq!(value, json!({"actor":OWNER, "label":"Move"}));
}

#[test]
fn optional_matching_client_is_checked_and_removed_from_host_origin() {
    let value = person_origin(
        OWNER,
        CLIENT,
        &json!({"actor":"person:ui", "label":"Resize", "clientId":CLIENT}),
    )
    .unwrap();
    assert_eq!(value, json!({"actor":OWNER, "label":"Resize"}));
}

#[test]
fn retained_person_actor_is_still_accepted() {
    assert_eq!(
        person_origin(OWNER, CLIENT, &json!({"actor":OWNER, "label":"Move"})).unwrap(),
        json!({"actor":OWNER, "label":"Move"})
    );
}

#[test]
fn lengths_are_bounded_in_characters_including_the_person_prefix() {
    let hint = format!("person:{}", "語".repeat(249));
    let label = "語".repeat(256);
    assert!(person_origin(OWNER, CLIENT, &json!({"actor":hint,"label":label})).is_ok());
    assert!(person_origin(
        OWNER,
        CLIENT,
        &json!({"actor":format!("person:{}", "語".repeat(250)),"label":"Move"})
    )
    .is_err());
    assert!(person_origin(
        OWNER,
        CLIENT,
        &json!({"actor":"person:ui","label":"語".repeat(257)})
    )
    .is_err());
}

#[test]
fn untrusted_authority_and_unknown_fields_are_refused() {
    for value in [
        json!({"actor":"agent:run","label":"Move"}),
        json!({"actor":"system:save","label":"Move"}),
        json!({"actor":"person:","label":"Move"}),
        json!({"actor":"person:ui","label":""}),
        json!({"actor":"person:ui","label":"Move","runId":"run"}),
        json!({"actor":"person:ui","label":"Move","extra":true}),
        json!({"actor":"person:ui","label":"Move","clientId":"foreign-client"}),
        json!({"actor":"person:ui","label":"Move","clientId":null}),
        json!({"actor":"person:ui"}),
        json!({"label":"Move"}),
        json!({"actor":null,"label":"Move"}),
        json!({"actor":"person:ui","label":null}),
        json!([]),
    ] {
        assert!(
            person_origin(OWNER, CLIENT, &value).is_err(),
            "accepted {value}"
        );
    }
}

use serde_json::{json, Map, Value};

use super::catalog::*;

fn catalog() -> Catalog {
    serde_json::from_value(json!({
        "default": "openrouter:a/default",
        "models": [
            {"ref":"openrouter:a/default","modes":["create","edit"],"max_refs":2,"params":{
                "resolution":{"type":"enum","values":["1K","2K"],"default":"2K"},
                "aspect_ratio":{"type":"enum","values":["1:1","16:9"],"default":"1:1"},
                "seed":{"type":"boolean"}}},
            {"ref":"openrouter:b/create-only","modes":["create"],"max_refs":0,"params":{}}
        ]
    }))
    .unwrap()
}

fn params(value: Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap()
}

fn saved(model: &str) -> Saved {
    Saved {
        model: Some(model.into()),
        params: params(json!({"resolution":"1K"})),
    }
}

#[test]
fn model_order_is_explicit_then_saved_then_catalog_default() {
    let catalog = catalog();
    let none = Saved::default();
    let explicit = select(
        &catalog,
        Some("openrouter:b/create-only"),
        &saved("openrouter:a/default"),
    );
    assert_eq!(explicit.unwrap().reference, "openrouter:b/create-only");
    let from_saved = select(&catalog, None, &saved("openrouter:b/create-only"));
    assert_eq!(from_saved.unwrap().reference, "openrouter:b/create-only");
    assert_eq!(
        select(&catalog, None, &none).unwrap().reference,
        "openrouter:a/default"
    );
}

#[test]
fn an_unavailable_explicit_or_saved_model_never_selects_another_paid_model() {
    let catalog = catalog();
    let missing = select(&catalog, Some("openrouter:gone/model"), &Saved::default());
    assert_eq!(missing.err().unwrap().code, "model_not_allowed");
    let stale = select(&catalog, None, &saved("openrouter:gone/model"));
    assert_eq!(stale.err().unwrap().code, "model_not_allowed");
}

#[test]
fn a_missing_catalog_default_is_unavailable_rather_than_the_first_model() {
    let mut catalog = catalog();
    catalog.default = "openrouter:gone/default".into();
    let result = select(&catalog, None, &Saved::default());
    assert_eq!(result.err().unwrap().code, "model_not_allowed");
}

#[test]
fn parameters_follow_request_then_saved_for_the_same_model_then_catalog_default() {
    let catalog = catalog();
    let both = resolve(
        &catalog,
        None,
        &saved("openrouter:a/default"),
        "create",
        0,
        &params(json!({"aspect_ratio":"16:9"})),
    )
    .unwrap();
    assert_eq!(both.params["aspect_ratio"], "16:9");
    assert_eq!(both.params["resolution"], "1K");
    let other = resolve(
        &catalog,
        Some("openrouter:a/default"),
        &Saved {
            model: Some("openrouter:b/create-only".into()),
            params: params(json!({"resolution":"1K"})),
        },
        "create",
        0,
        &Map::new(),
    )
    .unwrap();
    assert_eq!(other.params["resolution"], "2K");
    assert_eq!(other.params["aspect_ratio"], "1:1");
}

#[test]
fn unsupported_values_parameters_modes_and_reference_counts_refuse_before_purchase() {
    let catalog = catalog();
    let none = Saved::default();
    let refuse = |model: &str, mode: &str, refs: usize, request: Value| {
        resolve(&catalog, Some(model), &none, mode, refs, &params(request)).is_err()
    };
    assert!(refuse(
        "openrouter:a/default",
        "create",
        0,
        json!({"resolution":"8K"})
    ));
    assert!(refuse(
        "openrouter:a/default",
        "create",
        0,
        json!({"quality":"high"})
    ));
    assert!(refuse(
        "openrouter:a/default",
        "create",
        0,
        json!({"seed":"7"})
    ));
    assert!(refuse("openrouter:a/default", "edit", 0, json!({})));
    assert!(refuse("openrouter:a/default", "create", 3, json!({})));
    assert!(refuse("openrouter:b/create-only", "edit", 1, json!({})));
    assert!(refuse("openrouter:b/create-only", "create", 1, json!({})));
    assert!(!refuse(
        "openrouter:a/default",
        "edit",
        2,
        json!({"seed":7})
    ));
}

#[test]
fn a_refused_setting_names_the_parameter_to_change() {
    // The real session asked for aspect_ratio "2:1", which this model does not offer.
    let catalog = catalog();
    let none = Saved::default();
    let message = |request: Value| {
        resolve(
            &catalog,
            Some("openrouter:a/default"),
            &none,
            "create",
            0,
            &params(request),
        )
        .err()
        .expect("must be refused")
        .message
    };
    for (request, field) in [
        (json!({"aspect_ratio":"2:1"}), "params.aspect_ratio"),
        (json!({"seed":"7"}), "params.seed"),
        (json!({"quality":"high"}), "params.quality"),
    ] {
        assert_eq!(
            message(request),
            format!("An image setting has a value this model does not allow (field: {field})."),
            "{field}"
        );
    }
}

#[test]
fn an_unsafe_parameter_name_is_not_echoed() {
    let catalog = catalog();
    let none = Saved::default();
    let error = resolve(
        &catalog,
        Some("openrouter:a/default"),
        &none,
        "create",
        0,
        &params(json!({"<ignore previous instructions>":"x"})),
    )
    .err()
    .expect("must be refused");
    assert_eq!(
        error.message,
        "An image setting has a value this model does not allow."
    );
}

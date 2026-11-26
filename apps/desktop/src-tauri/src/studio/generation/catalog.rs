//! The authenticated media catalog and model resolution (contracts 13.4, SL10).
//! An unavailable explicit or saved choice never falls back to another paid model.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::cloud_api::Request;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::{Map, Number, Value};

use crate::studio::host::invalid_reason::bad_option;
use crate::studio::state::StudioState;
use crate::studio::{deadline::Deadline, host::errors};

pub(crate) const CATALOG_KINDS: [&str; 5] = ["image", "music", "voice", "sfx", "transcribe"];

pub(crate) fn valid_catalog_kind(kind: &str) -> bool {
    CATALOG_KINDS.contains(&kind)
}

#[derive(Clone, Deserialize)]
pub(crate) struct Param {
    #[serde(rename = "type")]
    pub(crate) kind: String,
    #[serde(default)]
    pub(crate) values: Vec<String>,
    #[serde(default)]
    pub(crate) default: String,
    pub(crate) min: Option<f64>,
    pub(crate) max: Option<f64>,
}

#[derive(Clone, Deserialize)]
pub(crate) struct Model {
    #[serde(rename = "ref")]
    pub(crate) reference: String,
    #[serde(default)]
    pub(crate) modes: Vec<String>,
    #[serde(default)]
    pub(crate) max_refs: usize,
    #[serde(default)]
    pub(crate) params: BTreeMap<String, Param>,
}

#[derive(Clone, Deserialize)]
pub(crate) struct Catalog {
    #[serde(default)]
    pub(crate) default: String,
    pub(crate) models: Vec<Model>,
}

#[derive(Clone, Default)]
pub(crate) struct Saved {
    pub(crate) model: Option<String>,
    pub(crate) params: Map<String, Value>,
}

#[derive(Clone, Default)]
pub(crate) struct PersonChips {
    pub(crate) model: Option<String>,
    pub(crate) params: Map<String, Value>,
    pub(crate) set_by_person: Vec<String>,
}

pub(crate) struct Resolved {
    pub(crate) model: String,
    pub(crate) params: Map<String, Value>,
}

pub(crate) struct Loaded {
    pub(crate) catalog: Catalog,
    pub(crate) raw: Value,
}

fn unavailable_model_for(kind: &str) -> ServiceError {
    let label = match kind {
        "music" => "music",
        "voice" => "voice",
        "sfx" => "sound effect",
        "transcribe" => "caption",
        _ => "image",
    };
    ServiceError::new(
        "model_not_allowed",
        format!("That {label} model is not available."),
        false,
    )
}

pub(super) async fn get_under_deadline<T>(
    deadline: Deadline,
    scoped: impl std::future::Future<Output = Result<T, ServiceError>>,
) -> Result<T, ServiceError> {
    let remaining = deadline.remaining(Duration::from_secs(30))?;
    tokio::time::timeout(remaining, scoped)
        .await
        .map_err(|_| errors::timeout())?
}

pub(crate) async fn load(
    state: &Arc<StudioState>,
    expected_epoch: u64,
    deadline: Deadline,
) -> Result<Loaded, ServiceError> {
    load_kind(state, "image", expected_epoch, deadline).await
}

pub(crate) async fn load_kind(
    state: &Arc<StudioState>,
    kind: &str,
    expected_epoch: u64,
    deadline: Deadline,
) -> Result<Loaded, ServiceError> {
    if !valid_catalog_kind(kind) {
        return Err(errors::invalid());
    }
    let query = [("kind", kind.to_owned())];
    let request = Request::get(&["v1", "media", "models"]).with_query(&query);
    let raw: Value = get_under_deadline(
        deadline,
        crate::cloud_api::send_scoped(&state.app, expected_epoch, request),
    )
    .await?;
    Ok(Loaded {
        catalog: parse(&raw)?,
        raw,
    })
}

pub(crate) fn parse(raw: &Value) -> Result<Catalog, ServiceError> {
    let catalog: Catalog =
        serde_json::from_value(raw.clone()).map_err(|_| errors::unavailable())?;
    if catalog.models.is_empty() || catalog.models.len() > 256 {
        return Err(errors::unavailable());
    }
    Ok(catalog)
}

pub(crate) fn select<'a>(
    catalog: &'a Catalog,
    explicit: Option<&str>,
    saved: &Saved,
) -> Result<&'a Model, ServiceError> {
    select_for_kind("image", catalog, explicit, saved, &PersonChips::default())
}

pub(crate) fn select_for_kind<'a>(
    kind: &str,
    catalog: &'a Catalog,
    explicit: Option<&str>,
    saved: &Saved,
    chips: &PersonChips,
) -> Result<&'a Model, ServiceError> {
    let wanted = explicit
        .or(chips.model.as_deref())
        .or(saved.model.as_deref())
        .unwrap_or(catalog.default.as_str());
    catalog
        .models
        .iter()
        .find(|model| model.reference == wanted)
        .ok_or_else(|| unavailable_model_for(kind))
}

pub(crate) fn parse_default_value(spec: &Param) -> Option<Value> {
    if spec.default.is_empty() {
        return None;
    }
    match spec.kind.as_str() {
        "boolean" => match spec.default.as_str() {
            "true" => Some(Value::Bool(true)),
            "false" => Some(Value::Bool(false)),
            _ => None,
        },
        "range" | "number" | "integer" => spec
            .default
            .parse::<i64>()
            .ok()
            .map(|n| Value::Number(n.into()))
            .or_else(|| {
                spec.default
                    .parse::<f64>()
                    .ok()
                    .and_then(Number::from_f64)
                    .map(Value::Number)
            }),
        _ => Some(Value::String(spec.default.clone())),
    }
}

pub(crate) fn resolve(
    catalog: &Catalog,
    explicit: Option<&str>,
    saved: &Saved,
    mode: &str,
    refs: usize,
    requested: &Map<String, Value>,
) -> Result<Resolved, ServiceError> {
    resolve_for_kind(
        "image",
        catalog,
        explicit,
        saved,
        &PersonChips::default(),
        mode,
        refs,
        requested,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn resolve_for_kind(
    kind: &str,
    catalog: &Catalog,
    explicit: Option<&str>,
    saved: &Saved,
    chips: &PersonChips,
    mode: &str,
    refs: usize,
    requested: &Map<String, Value>,
) -> Result<Resolved, ServiceError> {
    let model = select_for_kind(kind, catalog, explicit, saved, chips)?;
    let bad_mode = if kind == "image" {
        !matches!(mode, "create" | "edit")
            || !model.modes.iter().any(|s| s == mode)
            || (mode == "edit" && refs == 0)
    } else {
        mode != "create" || (!model.modes.is_empty() && !model.modes.iter().any(|s| s == mode))
    };
    if bad_mode || refs > model.max_refs {
        return Err(errors::invalid());
    }
    if let Some(unknown) = requested.keys().find(|k| !model.params.contains_key(*k)) {
        return Err(bad_option(&format!("params.{unknown}")));
    }
    let use_saved = saved.model.as_deref() == Some(model.reference.as_str());
    let mut params = Map::new();
    for (name, spec) in &model.params {
        if let Some(v) = requested.get(name).filter(|v| !v.is_null()) {
            check_value(name, spec, v)?;
        }
        let chosen = chips
            .set_by_person
            .iter()
            .any(|k| k == name)
            .then(|| chips.params.get(name))
            .flatten()
            .filter(|v| check_value(name, spec, v).is_ok())
            .cloned()
            .or_else(|| requested.get(name).filter(|v| !v.is_null()).cloned())
            .or_else(|| {
                use_saved
                    .then(|| saved.params.get(name))
                    .flatten()
                    .filter(|v| check_value(name, spec, v).is_ok())
                    .cloned()
            })
            .or_else(|| parse_default_value(spec));
        if let Some(v) = chosen.filter(|v| !v.is_null()) {
            check_value(name, spec, &v)?;
            params.insert(name.clone(), v);
        }
    }
    Ok(Resolved {
        model: model.reference.clone(),
        params,
    })
}

pub(crate) fn check_value(name: &str, spec: &Param, value: &Value) -> Result<(), ServiceError> {
    let valid = match spec.kind.as_str() {
        "enum" => value
            .as_str()
            .is_some_and(|t| spec.values.iter().any(|a| a == t)),
        "boolean" => value.is_boolean() || value.as_i64().is_some(),
        "range" | "number" | "integer" => value.as_f64().is_some_and(|n| {
            n.is_finite() && spec.min.is_none_or(|m| n >= m) && spec.max.is_none_or(|m| n <= m)
        }),
        "text" => value
            .as_str()
            .is_some_and(|t| !t.is_empty() && t.chars().count() <= 500),
        _ => false,
    };
    valid
        .then_some(())
        .ok_or_else(|| bad_option(&format!("params.{name}")))
}

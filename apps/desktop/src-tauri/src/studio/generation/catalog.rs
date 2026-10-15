//! The authenticated image catalog and model resolution (contracts 13.4). The server
//! stays the pricing authority: nothing here hardcodes a model or a price, and an
//! unavailable explicit or saved choice never falls back to another paid model.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::cloud_api::Request;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::{Map, Value};

use crate::studio::host::invalid_reason::bad_option;
use crate::studio::state::StudioState;
use crate::studio::{deadline::Deadline, host::errors};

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

/// The project's saved image choice, read from the Host document before begin.
#[derive(Clone, Default)]
pub(crate) struct Saved {
    pub(crate) model: Option<String>,
    pub(crate) params: Map<String, Value>,
}

/// A request resolved against one catalog model, ready for the Host and the paid POST.
pub(crate) struct Resolved {
    pub(crate) model: String,
    pub(crate) params: Map<String, Value>,
}

fn unavailable_model() -> ServiceError {
    ServiceError::new(
        "model_not_allowed",
        "That image model is not available.",
        false,
    )
}

/// The parsed catalog plus the exact server payload the picker receives.
pub(crate) struct Loaded {
    pub(crate) catalog: Catalog,
    pub(crate) raw: Value,
}

/// Contracts 13.7: the catalog GET is bounded by the caller's admission deadline, covering the
/// bearer refresh and the response. A GET is read-only, so dropping the future is safe; this is
/// the ordinary timeout, never the purchase-possible copy.
pub(super) async fn get_under_deadline<T>(
    deadline: Deadline,
    scoped: impl std::future::Future<Output = Result<T, ServiceError>>,
) -> Result<T, ServiceError> {
    let remaining = deadline.remaining(Duration::from_secs(30))?;
    tokio::time::timeout(remaining, scoped)
        .await
        .map_err(|_| errors::timeout())?
}

/// Existing bounded cloud GET, fenced to the grant's transition epoch.
pub(crate) async fn load(
    state: &Arc<StudioState>,
    expected_epoch: u64,
    deadline: Deadline,
) -> Result<Loaded, ServiceError> {
    let query = [("kind", "image".to_owned())];
    let request = Request::get(&["v1", "media", "models"]).with_query(&query);
    let raw: Value = get_under_deadline(
        deadline,
        crate::cloud_api::send_scoped(&state.app, expected_epoch, request),
    )
    .await?;
    let catalog = parse(&raw)?;
    Ok(Loaded { catalog, raw })
}

/// The server payload as a catalog: one to 256 models.
pub(crate) fn parse(raw: &Value) -> Result<Catalog, ServiceError> {
    let catalog: Catalog =
        serde_json::from_value(raw.clone()).map_err(|_| errors::unavailable())?;
    if catalog.models.is_empty() || catalog.models.len() > 256 {
        return Err(errors::unavailable());
    }
    Ok(catalog)
}

/// Explicit request model, then the saved project model, then the catalog default.
pub(crate) fn select<'a>(
    catalog: &'a Catalog,
    explicit: Option<&str>,
    saved: &Saved,
) -> Result<&'a Model, ServiceError> {
    let wanted = explicit
        .or(saved.model.as_deref())
        .unwrap_or(catalog.default.as_str());
    catalog
        .models
        .iter()
        .find(|model| model.reference == wanted)
        .ok_or_else(unavailable_model)
}

/// Validates mode, references and parameters against the chosen model and fills catalog
/// defaults. Precedence per parameter: request, then saved (same model only), then default.
pub(crate) fn resolve(
    catalog: &Catalog,
    explicit: Option<&str>,
    saved: &Saved,
    mode: &str,
    refs: usize,
    requested: &Map<String, Value>,
) -> Result<Resolved, ServiceError> {
    let model = select(catalog, explicit, saved)?;
    if !matches!(mode, "create" | "edit")
        || !model.modes.iter().any(|supported| supported == mode)
        || (mode == "edit" && refs == 0)
        || refs > model.max_refs
    {
        return Err(errors::invalid());
    }
    if let Some(unknown) = requested
        .keys()
        .find(|key| !model.params.contains_key(*key))
    {
        return Err(bad_option(&format!("params.{unknown}")));
    }
    let use_saved = saved.model.as_deref() == Some(model.reference.as_str());
    let mut params = Map::new();
    for (name, spec) in &model.params {
        let chosen = requested
            .get(name)
            .or_else(|| use_saved.then(|| saved.params.get(name)).flatten())
            .cloned()
            .or_else(|| (!spec.default.is_empty()).then(|| Value::String(spec.default.clone())));
        if let Some(value) = chosen {
            if value.is_null() {
                continue;
            }
            check_value(name, spec, &value)?;
            params.insert(name.clone(), value);
        }
    }
    Ok(Resolved {
        model: model.reference.clone(),
        params,
    })
}

/// `name` is the parameter's key, so a refusal tells the agent which setting to change.
fn check_value(name: &str, spec: &Param, value: &Value) -> Result<(), ServiceError> {
    let valid = match spec.kind.as_str() {
        "enum" => value
            .as_str()
            .is_some_and(|text| spec.values.iter().any(|allowed| allowed == text)),
        "boolean" => value.as_i64().is_some(),
        "range" | "number" | "integer" => value.as_f64().is_some_and(|number| {
            spec.min.is_none_or(|min| number >= min) && spec.max.is_none_or(|max| number <= max)
        }),
        _ => false,
    };
    if valid {
        Ok(())
    } else {
        Err(bad_option(&format!("params.{name}")))
    }
}

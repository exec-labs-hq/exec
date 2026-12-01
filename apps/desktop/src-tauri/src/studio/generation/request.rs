//! The begin request (contracts 13.4, 13.9, and SL10): strict wire shape for image and audio
//! (`music`, `voice`, `sfx`), exclusive placement, and Host call arguments.

use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::{Map, Number, Value};

use super::job::JobKind;
use crate::studio::{host::errors, validation};

#[path = "request_host.rs"]
mod request_host;
pub(in crate::studio) use request_host::{begin_args, host_request};

#[path = "request_claim.rs"]
mod claim;
pub(super) use claim::{find_asset_replay, replay_output, request_claim};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::studio) struct Point {
    x: Number,
    y: Number,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum PlaceStart {
    Frame(u64),
    End(String),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::studio) struct Place {
    track: Option<String>,
    start: Option<PlaceStart>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::studio) struct Wire {
    pub(in crate::studio) kind: Option<String>,
    #[serde(default)]
    pub(in crate::studio) prompt: String,
    pub(in crate::studio) text: Option<String>,
    count: Option<u8>,
    pub(in crate::studio) model: Option<String>,
    pub(in crate::studio) params: Option<Map<String, Value>>,
    pub(in crate::studio) refs: Option<Vec<String>>,
    reference: Option<String>,
    pub(in crate::studio) mode: Option<String>,
    target: Option<String>,
    near: Option<String>,
    group: Option<String>,
    at: Option<Point>,
    pub(super) place: Option<Place>,
    pub(in crate::studio) node: Option<String>,
    pub(in crate::studio) clip: Option<String>,
    pub(in crate::studio) language: Option<String>,
    pub(in crate::studio) to_captions: Option<bool>,
    #[serde(rename = "assetOnly", default)]
    pub(super) asset_only: bool,
    #[serde(rename = "requestId")]
    pub(super) request_id: Option<String>,
}

impl Wire {
    pub(in crate::studio) fn media_kind(&self) -> &str {
        self.kind.as_deref().unwrap_or("image")
    }

    pub(in crate::studio) fn job_kind(&self) -> JobKind {
        match self.media_kind() {
            "image" => JobKind::Image,
            "transcribe" => JobKind::Transcribe,
            _ => JobKind::Audio,
        }
    }
}

pub(crate) enum Start {
    Fresh(Value),
    Retry(String),
}

pub(crate) fn invalid_request() -> ServiceError {
    ServiceError::new("invalid_request", errors::invalid().message, false)
}

impl Start {
    /// The media kind a fresh request names, for refusal copy only. Anything unknown, and every retry
    /// (whose kind lives in a stored record), yields `""`, which selects the neutral wording.
    pub(crate) fn requested_kind(&self) -> &str {
        match self {
            Self::Fresh(request) => request
                .get("kind")
                .and_then(Value::as_str)
                .filter(|kind| super::catalog::valid_catalog_kind(kind))
                .unwrap_or(""),
            Self::Retry(_) => "",
        }
    }

    pub(crate) fn from_parts(
        request: Option<Value>,
        retry_of: Option<String>,
    ) -> Result<Self, ServiceError> {
        match (request, retry_of) {
            (Some(request), None) => Ok(Self::Fresh(request)),
            (None, Some(id)) => {
                validation::id(&id).map_err(|_| invalid_request())?;
                Ok(Self::Retry(id))
            }
            _ => Err(invalid_request()),
        }
    }
}

pub(in crate::studio) struct Parsed {
    pub(in crate::studio) wire: Wire,
    pub(in crate::studio) count: u8,
    pub(in crate::studio) retry_of: Option<String>,
}

pub(in crate::studio) fn parse(request: &Value) -> Result<(Wire, u8), ServiceError> {
    if request.get("at").is_some_and(|at| !at.is_object())
        || request.get("place").is_some_and(|p| !p.is_object())
    {
        return Err(errors::invalid());
    }
    let mut wire: Wire = serde_json::from_value(request.clone()).map_err(|_| errors::invalid())?;
    let kind = wire.media_kind().to_owned();
    let count = wire.count.unwrap_or(1);
    if !claim::valid_asset_request(&wire, count) {
        return Err(errors::invalid());
    }
    let exact = wire.at.as_ref().is_some_and(|at| {
        [&at.x, &at.y]
            .iter()
            .all(|number| number.as_f64().is_some_and(f64::is_finite))
    });
    if wire
        .model
        .as_ref()
        .is_some_and(|model| model.is_empty() || model.len() > 256)
        || (wire.at.is_some()
            && (!exact || wire.target.is_some() || wire.near.is_some() || wire.group.is_some()))
    {
        return Err(errors::invalid());
    }
    if let Some(ref_id) = wire.reference.take() {
        validation::id(&ref_id)?;
        if kind != "voice" {
            return Err(errors::invalid());
        }
        if wire.refs.is_none() {
            wire.refs = Some(vec![ref_id]);
        }
    }
    if let Some(place) = &wire.place {
        if let Some(track) = &place.track {
            validation::id(track)?;
        }
        if matches!(&place.start, Some(PlaceStart::End(s)) if s != "end") {
            return Err(errors::invalid());
        }
    }
    match kind.as_str() {
        "transcribe" => {
            if (wire.node.is_some() == wire.clip.is_some())
                || !wire.prompt.is_empty()
                || wire.text.is_some()
                || wire.count.is_some()
                || wire.target.is_some()
                || wire.near.is_some()
                || wire.group.is_some()
                || wire.at.is_some()
                || wire.place.is_some()
                || wire.refs.as_ref().is_some_and(|r| !r.is_empty())
                || wire
                    .language
                    .as_deref()
                    .is_some_and(|l| l.trim().is_empty() || l.len() > 32)
            {
                return Err(errors::invalid());
            }
            for id in [&wire.node, &wire.clip].into_iter().flatten() {
                validation::id(id)?;
            }
            return Ok((wire, 0));
        }
        "image" => {
            if wire.prompt.trim().is_empty()
                || wire.prompt.chars().count() > 4000
                || wire.text.is_some()
                || wire.place.is_some()
                || !(1..=4).contains(&count)
                || wire.refs.as_ref().is_some_and(|refs| refs.len() > 4)
            {
                return Err(errors::invalid());
            }
        }
        "music" | "sfx" => {
            if wire.prompt.trim().is_empty()
                || wire.prompt.chars().count() > 2000
                || wire.text.is_some()
                || count != 1
                || wire.target.is_some()
                || wire.mode.as_deref().is_some_and(|m| m != "create")
                || wire.refs.as_ref().is_some_and(|refs| !refs.is_empty())
            {
                return Err(errors::invalid());
            }
        }
        "voice" => {
            let Some(text) = wire.text.as_deref() else {
                return Err(errors::invalid());
            };
            if text.trim().is_empty()
                || text.chars().count() > 5000
                || !wire.prompt.is_empty()
                || count != 1
                || wire.target.is_some()
                || wire.mode.as_deref().is_some_and(|m| m != "create")
                || wire.refs.as_ref().is_some_and(|refs| refs.len() > 3)
            {
                return Err(errors::invalid());
            }
        }
        _ => return Err(errors::invalid()),
    }
    if [
        wire.node.is_some(),
        wire.clip.is_some(),
        wire.language.is_some(),
        wire.to_captions.is_some(),
    ]
    .into_iter()
    .any(|present| present)
    {
        return Err(errors::invalid());
    }
    for id in wire.refs.iter().flatten().chain(
        [&wire.target, &wire.near, &wire.group]
            .into_iter()
            .flatten(),
    ) {
        validation::id(id)?;
    }
    Ok((wire, count))
}

pub(in crate::studio) fn from_source(source: &Value, failed: &str) -> Result<Parsed, ServiceError> {
    let (wire, count) = parse(source.get("request").ok_or_else(errors::unavailable)?)?;
    let total = source.get("total").and_then(Value::as_u64);
    if wire.model.is_none() || total != Some(u64::from(count)) {
        return Err(errors::unavailable());
    }
    Ok(Parsed {
        wire,
        count,
        retry_of: Some(failed.to_owned()),
    })
}

pub(in crate::studio) fn retry_error(error: ServiceError) -> ServiceError {
    retry_error_for_kind(error, JobKind::Image)
}

pub(in crate::studio) fn retry_error_for_kind(error: ServiceError, kind: JobKind) -> ServiceError {
    if error.code == "conflict" {
        let copy = match kind {
            JobKind::Image => "This image was already retried.",
            JobKind::Audio => "This audio was already retried.",
            JobKind::Transcribe => "This transcription was already retried.",
        };
        return ServiceError::new("conflict", copy, false);
    }
    error
}

#[cfg(test)]
#[path = "request_kind_tests.rs"]
mod requested_kind_tests;

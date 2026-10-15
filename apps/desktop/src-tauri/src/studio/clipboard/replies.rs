//! Bounded shape checks for host replies. Native never forwards a value it has not validated.
use base64::Engine;
use exec_domain::reliability::ServiceError;
use serde_json::{Map, Value};

use super::{MAX_HTML, MAX_IMAGES, MAX_IMAGE_BYTES, MAX_PASTED_NODES, MAX_PLAIN, MAX_TOTAL_BYTES};
use crate::studio::{host::errors, manifest, response_validation, validation};

pub(super) struct Image {
    pub(super) hash: String,
    pub(super) bytes: Vec<u8>,
}
pub(super) struct Prepared {
    pub(super) update: String,
    pub(super) node_ids: Vec<String>,
    pub(super) images: Vec<Image>,
}
pub(super) struct Committed {
    pub(super) node_ids: Vec<String>,
    pub(super) update: String,
    pub(super) history: Value,
}

fn exact<'a>(value: &'a Value, keys: &[&str]) -> Result<&'a Map<String, Value>, ServiceError> {
    let object = value.as_object().ok_or_else(errors::unavailable)?;
    if object.len() != keys.len() || keys.iter().any(|key| !object.contains_key(*key)) {
        return Err(errors::unavailable());
    }
    Ok(object)
}

fn node_ids(value: &Value, limit: usize) -> Result<Vec<String>, ServiceError> {
    let list = value.as_array().ok_or_else(errors::unavailable)?;
    if list.is_empty() || list.len() > limit {
        return Err(errors::unavailable());
    }
    list.iter()
        .map(|id| {
            let id = id.as_str().ok_or_else(errors::unavailable)?;
            validation::id(id).map_err(|_| errors::unavailable())?;
            Ok(id.to_owned())
        })
        .collect()
}

pub(super) fn copy(value: &Value) -> Result<(String, String), ServiceError> {
    let object = exact(value, &["html", "plainText"])?;
    let html = object["html"].as_str().ok_or_else(errors::unavailable)?;
    let text = object["plainText"]
        .as_str()
        .ok_or_else(errors::unavailable)?;
    if html.is_empty() || html.len() > MAX_HTML || text.len() > MAX_PLAIN {
        return Err(errors::too_large());
    }
    Ok((html.to_owned(), text.to_owned()))
}

fn decode(value: &str, limit: usize) -> Result<Vec<u8>, ServiceError> {
    if value.len() > limit.div_ceil(3) * 4 {
        return Err(errors::too_large());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(value)
        .map_err(|_| errors::unavailable())?;
    if bytes.len() > limit {
        return Err(errors::too_large());
    }
    Ok(bytes)
}

/// The scene HTML a `.fig` was read into; it is adopted exactly as pasted HTML is.
pub(super) fn fig_html(value: &Value) -> Result<String, ServiceError> {
    let html = exact(value, &["html"])?["html"]
        .as_str()
        .ok_or_else(errors::unavailable)?;
    if html.is_empty() {
        return Err(errors::unavailable());
    }
    if html.len() > MAX_HTML {
        return Err(errors::too_large());
    }
    Ok(html.to_owned())
}

pub(super) fn prepared(value: &Value) -> Result<Prepared, ServiceError> {
    let object = exact(value, &["update", "nodeIds", "images"])?;
    let update = object["update"].as_str().ok_or_else(errors::unavailable)?;
    validation::validate_update(update)?;
    let images = object["images"]
        .as_array()
        .ok_or_else(errors::unavailable)?;
    if images.len() > MAX_IMAGES {
        return Err(errors::too_large());
    }
    let mut total = update.len();
    let mut seen = std::collections::HashSet::new();
    let mut decoded = Vec::with_capacity(images.len());
    for image in images {
        let image = exact(image, &["hash", "bytes"])?;
        let hash = image["hash"].as_str().ok_or_else(errors::unavailable)?;
        let encoded = image["bytes"].as_str().ok_or_else(errors::unavailable)?;
        if !manifest::image_reference(hash, "png") || !seen.insert(hash.to_owned()) {
            return Err(errors::unavailable());
        }
        total += encoded.len();
        if total > MAX_TOTAL_BYTES {
            return Err(errors::too_large());
        }
        decoded.push(Image {
            hash: hash.to_owned(),
            bytes: decode(encoded, MAX_IMAGE_BYTES)?,
        });
    }
    Ok(Prepared {
        update: update.to_owned(),
        node_ids: node_ids(&object["nodeIds"], MAX_PASTED_NODES)?,
        images: decoded,
    })
}

pub(super) fn committed(value: &Value, expected: &[String]) -> Result<Committed, ServiceError> {
    let object = exact(value, &["nodeIds", "update", "history"])?;
    let ids = node_ids(&object["nodeIds"], MAX_PASTED_NODES)?;
    let update = object["update"].as_str().ok_or_else(errors::unavailable)?;
    validation::validate_update(update)?;
    response_validation::history(&object["history"])?;
    if ids != expected {
        return Err(errors::unavailable());
    }
    Ok(Committed {
        node_ids: ids,
        update: update.to_owned(),
        history: object["history"].clone(),
    })
}

/// A registered image reply must be the exact empty object, as for the import owner.
pub(super) fn registered(value: &Value) -> Result<(), ServiceError> {
    if value.as_object().is_none_or(|object| !object.is_empty()) {
        return Err(errors::unavailable());
    }
    Ok(())
}

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::super::catalog::Resolved;
use super::super::job::JobKind;
#[cfg(test)]
use super::super::request;
use super::super::request::Parsed;
use crate::studio::{files::Root, host::errors, manifest, validation};

pub(super) type Confirmed = (Vec<String>, Vec<(String, String)>);

pub(super) fn check_generation_target(
    kind: JobKind,
    root: Root,
    has_timeline_position: bool,
    asset_only: bool,
) -> Result<(), ServiceError> {
    if asset_only {
        return if root.is_editor() {
            Ok(())
        } else {
            Err(ServiceError::new(
                "invalid_arguments",
                "Generate video assets in a video project.",
                false,
            ))
        };
    }
    match kind {
        JobKind::Image => {
            if root.is_editor() {
                return Err(ServiceError::new(
                    "invalid_arguments",
                    "Create images on a Canvas.",
                    false,
                ));
            }
            Ok(())
        }
        JobKind::Audio => {
            if !root.is_editor() {
                return Err(ServiceError::new(
                    "invalid_arguments",
                    "Add audio to an Editor timeline.",
                    false,
                ));
            }
            if !has_timeline_position {
                return Err(ServiceError::new(
                    "invalid_arguments",
                    "Choose where to add the audio on the video timeline.",
                    false,
                ));
            }
            Ok(())
        }
        JobKind::Transcribe => Ok(()),
    }
}

#[cfg(test)]
pub(in super::super) fn confirm_for_tests(
    reply: &Value,
    count: usize,
    refs: usize,
) -> Result<Confirmed, ServiceError> {
    confirm_for_kind(JobKind::Image, reply, count, refs)
}

pub(in super::super) fn confirm_for_kind(
    kind: JobKind,
    reply: &Value,
    count: usize,
    refs: usize,
) -> Result<Confirmed, ServiceError> {
    let placeholder_count = if kind == JobKind::Audio {
        let clip = reply
            .get("clip")
            .and_then(Value::as_str)
            .ok_or_else(errors::unavailable)?;
        validation::id(clip)?;
        0
    } else {
        count
    };
    confirm_placement(kind, reply, placeholder_count, refs)
}

pub(super) fn confirm_asset(
    kind: JobKind,
    reply: &Value,
    refs: usize,
) -> Result<Confirmed, ServiceError> {
    if reply.get("clip").is_some() {
        return Err(errors::unavailable());
    }
    confirm_placement(kind, reply, 0, refs)
}

fn confirm_placement(
    kind: JobKind,
    reply: &Value,
    placeholder_count: usize,
    refs: usize,
) -> Result<Confirmed, ServiceError> {
    let ids = reply
        .get("placeholders")
        .and_then(Value::as_array)
        .filter(|ids| ids.len() == placeholder_count)
        .ok_or_else(errors::unavailable)?;
    let mut placeholders = Vec::new();
    for id in ids {
        let id = id.as_str().ok_or_else(errors::unavailable)?;
        validation::id(id)?;
        placeholders.push(id.to_owned());
    }
    let stored = reply
        .get("refs")
        .and_then(Value::as_array)
        .filter(|stored| stored.len() == refs)
        .ok_or_else(errors::unavailable)?;
    let mut held = Vec::new();
    for item in stored {
        let hash = item
            .get("hash")
            .and_then(Value::as_str)
            .ok_or_else(errors::unavailable)?;
        let ext = item
            .get("ext")
            .and_then(Value::as_str)
            .ok_or_else(errors::unavailable)?;
        let valid_ref = match kind {
            JobKind::Image => manifest::image_reference(hash, ext),
            JobKind::Audio => manifest::audio_reference(hash, ext),
            JobKind::Transcribe => false,
        };
        if !valid_ref {
            return Err(errors::unavailable());
        }
        held.push((hash.to_owned(), ext.to_owned()));
    }
    Ok((placeholders, held))
}

pub(super) fn confirm_filled(reply: &Value) -> Option<Vec<Value>> {
    let items = reply.get("filled")?.as_array()?;
    items
        .iter()
        .map(|item| {
            let id = item.get("id")?.as_str()?;
            validation::id(id).ok()?;
            let name = item.get("name")?.as_str()?;
            let kind = item.get("type")?.as_str()?;
            Some(json!({"id": id, "name": name, "type": kind}))
        })
        .collect()
}

pub(in crate::studio::generation) fn requested_length_s(
    _parsed: &Parsed,
    resolved: &Resolved,
) -> Option<u64> {
    let val = resolved.params.get("length_s")?;
    val.as_u64().filter(|v| *v >= 1).or_else(|| {
        val.as_f64()
            .filter(|v| v.is_finite() && *v >= 1.0)
            .map(|v| v.round() as u64)
    })
}

#[cfg(test)]
pub(in super::super) fn parse_for_tests(request: &Value) -> Result<u8, ServiceError> {
    request::parse(request).map(|(_, count)| count)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn surface_target_rejects_image_on_editor_and_audio_on_canvas() {
        for root in [Root::Saved, Root::Drafts] {
            assert!(check_generation_target(JobKind::Image, root, false, true).is_err());
            assert!(check_generation_target(JobKind::Audio, root, true, false)
                .is_err_and(|error| error.code == "invalid_arguments"));
            assert!(check_generation_target(JobKind::Image, root, false, false).is_ok());
            assert!(check_generation_target(JobKind::Transcribe, root, false, false).is_ok());
        }
        for root in [Root::EditorSaved, Root::EditorDrafts] {
            assert!(check_generation_target(JobKind::Image, root, false, true).is_ok());
            assert!(check_generation_target(JobKind::Audio, root, false, true).is_ok());
            assert!(check_generation_target(JobKind::Image, root, false, false)
                .is_err_and(|error| error.code == "invalid_arguments"));
            assert!(check_generation_target(JobKind::Audio, root, false, false).is_err());
            assert!(check_generation_target(JobKind::Audio, root, true, false).is_ok());
            assert!(check_generation_target(JobKind::Transcribe, root, false, false).is_ok());
        }
    }
}

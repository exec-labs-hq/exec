//! Decode the existing flat IPC fields before native authority or file effects.
use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use tauri::ipc::InvokeBody;

use crate::studio::{
    exchange_marker,
    host::errors,
    import_job::{Point, Replacement, Target},
    manifest, validation,
};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum ImportDestination {
    Timeline,
}

#[derive(Deserialize)]
pub(super) struct MediaImportArgs {
    pub(super) project_id: String,
    pub(super) client_id: String,
    pub(super) source: String,
    pub(super) destination: Option<ImportDestination>,
    pub(super) drop_token: Option<String>,
    pub(super) at: Option<Point>,
    pub(super) replace: Option<Replacement>,
    #[serde(default)]
    pub(super) fill_node_id: Option<String>,
}

pub(super) fn decode(body: &InvokeBody) -> Result<MediaImportArgs, ServiceError> {
    match body {
        InvokeBody::Json(value) => {
            serde_json::from_value(value.clone()).map_err(|_| errors::invalid())
        }
        InvokeBody::Raw(_) => Err(errors::invalid()),
    }
}

pub(super) fn validate(
    source: &str,
    drop_token: Option<&str>,
    at: Option<&Point>,
    replace: Option<&Replacement>,
    fill_node_id: Option<&str>,
    timeline: bool,
) -> Result<Target, ServiceError> {
    if !matches!(source, "dialog" | "clipboard" | "drop")
        || (source == "drop") != drop_token.is_some()
        || at.is_some_and(|at| !at.x.is_finite() || !at.y.is_finite())
        || (replace.is_some() && fill_node_id.is_some())
    {
        return Err(errors::invalid());
    }
    if let Some(token) = drop_token {
        if !exchange_marker::uuid_name(token) {
            return Err(errors::invalid());
        }
    }
    if timeline {
        if at.is_some() || replace.is_some() || fill_node_id.is_some() {
            return Err(errors::invalid());
        }
        return Ok(Target::Timeline);
    }
    if let Some(replace) = replace {
        if source != "dialog"
            || at.is_some()
            || drop_token.is_some()
            || replace.fill_index > 99_999
            || !manifest::image_reference(&replace.expected_hash, "png")
        {
            return Err(errors::invalid());
        }
        validation::id(&replace.node_id)?;
        return Ok(Target::Replace(replace.clone()));
    }
    if let Some(node_id) = fill_node_id {
        if source != "dialog" || at.is_some() || drop_token.is_some() {
            return Err(errors::invalid());
        }
        validation::id(node_id)?;
        return Ok(Target::Fill {
            node_id: node_id.to_owned(),
        });
    }
    Ok(Target::Place { at: at.cloned() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn flat_wire_fields_and_optional_omission_remain_compatible() {
        let input = decode(&InvokeBody::Json(json!({
            "project_id": "project", "client_id": "client", "source": "dialog",
            "extra": "ignored as by the original Tauri argument decoder"
        })))
        .unwrap();
        assert_eq!(input.project_id, "project");
        assert_eq!(input.client_id, "client");
        assert_eq!(input.source, "dialog");
        assert!(input.destination.is_none());
        assert!(input.drop_token.is_none());
        assert!(input.at.is_none());
        assert!(input.replace.is_none());
        assert!(input.fill_node_id.is_none());

        let fill = decode(&InvokeBody::Json(json!({
            "project_id": "project",
            "client_id": "client",
            "source": "dialog",
            "fill_node_id": "12:4"
        })))
        .unwrap();
        assert_eq!(fill.fill_node_id.as_deref(), Some("12:4"));
    }

    #[test]
    fn timeline_destination_is_explicit() {
        let input = decode(&InvokeBody::Json(json!({
            "project_id": "project",
            "client_id": "client",
            "source": "dialog",
            "destination": "timeline"
        })))
        .unwrap();
        assert!(matches!(
            input.destination,
            Some(ImportDestination::Timeline)
        ));
    }

    #[test]
    fn nested_point_and_replacement_keep_their_existing_strict_shapes() {
        let input = decode(&InvokeBody::Json(json!({
            "project_id": "project", "client_id": "client", "source": "dialog",
            "at": {"x": 10, "y": 20}, "drop_token": null,
            "replace": {"nodeId":"node", "fillIndex": 0, "expectedHash":"hash"}
        })))
        .unwrap();
        assert_eq!(input.at.as_ref().unwrap().x, 10.0);
        assert_eq!(input.replace.unwrap().node_id, "node");
        for invalid in [
            json!({"x": 10, "y": 20, "extra": true}),
            json!({"x":"10", "y":20}),
        ] {
            assert!(decode(&InvokeBody::Json(json!({
                "project_id":"project", "client_id":"client", "source":"clipboard",
                "at":invalid
            })))
            .is_err());
        }
    }

    #[test]
    fn malformed_flat_or_raw_payloads_refuse_before_any_native_effect() {
        for invalid in [
            json!({}),
            json!([]),
            json!(null),
            json!({
                "project_id":"project", "client_id":"client", "source":"dialog",
                "destination":"arbitrary"
            }),
            json!({
                "project_id":"project", "client_id":7, "source":"dialog"
            }),
        ] {
            assert!(decode(&InvokeBody::Json(invalid)).is_err());
        }
        assert!(decode(&InvokeBody::Raw(vec![])).is_err());
    }

    #[test]
    fn timeline_target_rejects_canvas_placement_arguments() {
        assert!(matches!(
            validate("dialog", None, None, None, None, true),
            Ok(Target::Timeline)
        ));
        assert!(matches!(
            validate("dialog", None, None, None, None, false),
            Ok(Target::Place { at: None })
        ));
        let at = Point { x: 0.0, y: 0.0 };
        let replacement = Replacement {
            node_id: "12:4".into(),
            fill_index: 0,
            expected_hash: "a".repeat(40),
        };
        assert!(validate("dialog", None, Some(&at), None, None, true).is_err());
        assert!(validate("dialog", None, None, Some(&replacement), None, true).is_err());
        assert!(validate("dialog", None, None, None, Some("12:4"), true).is_err());
    }
}

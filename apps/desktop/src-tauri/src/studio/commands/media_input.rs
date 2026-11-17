//! Decode the existing flat IPC fields before native authority or file effects.
use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use tauri::ipc::InvokeBody;

use crate::studio::{
    host::errors,
    import_job::{Point, Replacement},
};

#[derive(Deserialize)]
pub(super) struct MediaImportArgs {
    pub(super) project_id: String,
    pub(super) client_id: String,
    pub(super) source: String,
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
                "project_id":"project", "client_id":7, "source":"dialog"
            }),
        ] {
            assert!(decode(&InvokeBody::Json(invalid)).is_err());
        }
        assert!(decode(&InvokeBody::Raw(vec![])).is_err());
    }
}

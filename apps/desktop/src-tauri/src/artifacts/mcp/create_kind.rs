//! The `kind` an agent asks for when it creates an artifact.
use exec_domain::manifests::artifact::ArtifactKind;
use exec_domain::reliability::ServiceError;
use serde_json::{Map, Value};

use crate::artifacts::files::invalid;

/// `create.kind`, defaulting to a plain artifact. Anything else is an error, never a quiet
/// fallback: the agent asked for something specific and must hear that it did not get it. An
/// explanation (a lesson) is no longer an artifact: it is written in the chat as an interactive view.
pub(super) fn create_kind(create: &Map<String, Value>) -> Result<ArtifactKind, ServiceError> {
    match create.get("kind") {
        None => Ok(ArtifactKind::Artifact),
        Some(Value::String(kind)) if kind == "artifact" => Ok(ArtifactKind::Artifact),
        Some(Value::String(kind)) if kind == ArtifactKind::EXPLANATION => Err(invalid(
            "Lessons are no longer saved as artifacts. Write the lesson in your reply as an interactive view, as your Exec view guidance describes.",
        )),
        Some(_) => Err(invalid("kind must be \"artifact\".")),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn create(value: Value) -> Map<String, Value> {
        value.as_object().cloned().unwrap()
    }

    #[test]
    fn no_kind_is_a_plain_artifact() {
        assert_eq!(
            create_kind(&create(json!({ "title": "A" }))).unwrap(),
            ArtifactKind::Artifact
        );
        assert_eq!(
            create_kind(&create(json!({ "kind": "artifact" }))).unwrap(),
            ArtifactKind::Artifact
        );
    }

    #[test]
    fn an_explanation_is_refused_with_where_lessons_go_now() {
        let error = create_kind(&create(json!({ "kind": "explanation" }))).unwrap_err();
        assert_eq!(error.code, "invalid_arguments");
        assert!(error.message.contains("interactive view"));
    }

    #[test]
    fn anything_else_is_refused_not_ignored() {
        for bad in [
            json!("dashboard"),
            json!(""),
            json!(3),
            json!(null),
            json!(["explanation"]),
        ] {
            let error = create_kind(&create(json!({ "kind": bad }))).unwrap_err();
            assert_eq!(error.code, "invalid_arguments");
        }
    }
}

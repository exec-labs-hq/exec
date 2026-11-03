//! Strict additive retry identity for ordinary managed chat creation.

use exec_domain::reliability::ServiceError;
use serde::Deserialize;

pub(super) struct CreateArgs {
    pub thread_id: String,
    pub harness_id: String,
    pub model_id: Option<String>,
    pub planning_request: Option<String>,
    pub conversation_id: String,
}

impl<'de> Deserialize<'de> for CreateArgs {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        CreateInput::deserialize(deserializer)?
            .try_into()
            .map_err(serde::de::Error::custom)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CreateInput {
    thread_id: String,
    harness_id: String,
    model_id: Option<String>,
    planning_intent: Option<String>,
    request_id: Option<String>,
}

impl TryFrom<CreateInput> for CreateArgs {
    type Error = String;
    fn try_from(input: CreateInput) -> Result<Self, Self::Error> {
        let conversation_id = match input.request_id {
            Some(id) => {
                let parsed = uuid::Uuid::parse_str(&id)
                    .map_err(|_| "The chat request identity is invalid.")?;
                if parsed.to_string() != id {
                    return Err("The chat request identity is invalid.".into());
                }
                id
            }
            None => uuid::Uuid::new_v4().to_string(),
        };
        let planning_request =
            validate_planning_request(input.planning_intent).map_err(|error| error.message)?;
        Ok(Self {
            thread_id: input.thread_id,
            harness_id: input.harness_id,
            model_id: input.model_id,
            planning_request,
            conversation_id,
        })
    }
}

fn validate_planning_request(request: Option<String>) -> Result<Option<String>, ServiceError> {
    let Some(request) = request else {
        return Ok(None);
    };
    if request.trim().is_empty()
        || request.len() > exec_domain::store::orchestration::MAX_TASK_BYTES
    {
        return Err(ServiceError::new(
            "invalid_request",
            "The planning request must contain up to 16 KiB of text.",
            false,
        ));
    }
    Ok(Some(request))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn project_session_create_payload_keeps_strict_snake_case_fields() {
        for extra in [
            serde_json::json!({"requestId":"ad735498-c874-45fe-bb85-8887866342e7"}),
            serde_json::json!({"user_id":"renderer-cannot-select-account"}),
            serde_json::json!({"conversation_id":"renderer-cannot-select-chat"}),
            serde_json::json!({"modelId":"unexpected-casing"}),
            serde_json::json!({"planningIntent":"unexpected-casing"}),
        ] {
            let mut input = serde_json::json!({"thread_id":"project","harness_id":"codex"});
            input
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            assert!(serde_json::from_value::<CreateArgs>(input).is_err());
        }
    }
    #[test]
    fn project_session_create_payload_accepts_stable_retry_identity() {
        let args:CreateArgs=serde_json::from_value(serde_json::json!({
            "thread_id":"project","harness_id":"codex","request_id":"ad735498-c874-45fe-bb85-8887866342e7"
        })).unwrap();
        assert_eq!(args.conversation_id, "ad735498-c874-45fe-bb85-8887866342e7");
        for extra in [
            serde_json::json!({"request_id":"../chat"}),
            serde_json::json!({"request_id":"AD735498-C874-45FE-BB85-8887866342E7"}),
            serde_json::json!({"purpose":"personal"}),
        ] {
            let mut value = serde_json::json!({"thread_id":"project","harness_id":"codex"});
            value
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            assert!(serde_json::from_value::<CreateArgs>(value).is_err());
        }
        let normal: CreateArgs =
            serde_json::from_value(serde_json::json!({"thread_id":"project","harness_id":"codex"}))
                .unwrap();
        assert!(uuid::Uuid::parse_str(&normal.conversation_id).is_ok());
    }
    #[test]
    fn planning_request_requires_meaningful_bounded_text() {
        assert!(validate_planning_request(None).unwrap().is_none());
        assert!(validate_planning_request(Some("Plan OAuth".into()))
            .unwrap()
            .is_some());
        assert!(validate_planning_request(Some("  ".into())).is_err());
        assert!(validate_planning_request(Some("x".repeat(16 * 1024 + 1))).is_err());
    }
}

use exec_domain::harness_host::runtime::operations::personal_bot;
use exec_domain::harness_host::runtime::operations::personal_engine;
use exec_domain::harness_host::runtime::operations::personal_identity;
use exec_domain::reliability::ServiceError;
use exec_domain::store::tasks::{PersonalIdentityPatch, PersonalNameMatch};
use serde::Deserialize;

use super::super::support::{decode, to_json};
use crate::services::Services;

pub(super) fn create(
    services: &Services,
    user: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args = decode(payload)?;
    to_json(&services.runtime.block_on(personal_bot::create(
        services.harness.clone(),
        services.tasks.clone(),
        user,
        args,
    ))?)
}

pub(super) fn get(
    services: &Services,
    user: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: Get = decode(payload)?;
    to_json(&services.runtime.block_on(personal_identity::get(
        services.harness.clone(),
        user,
        args.conversation_id,
    ))?)
}

pub(super) fn engine(
    services: &Services,
    user: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args = decode(payload)?;
    to_json(&services.runtime.block_on(personal_engine::update(
        services.harness.clone(),
        user,
        args,
    ))?)
}

pub(super) fn update(
    services: &Services,
    user: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: Update = decode(payload)?;
    to_json(&services.runtime.block_on(personal_identity::update(
        services.harness.clone(),
        user,
        args.conversation_id,
        args.patch,
    ))?)
}

pub(super) fn page(
    services: &Services,
    user: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: Page = decode(payload)?;
    to_json(&services.runtime.block_on(personal_identity::page(
        services.harness.clone(),
        user,
        args.query,
        args.matching,
        args.cursor,
        args.limit,
    ))?)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Get {
    conversation_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Update {
    conversation_id: String,
    patch: PersonalIdentityPatch,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Page {
    query: Option<String>,
    #[serde(default, rename = "match")]
    matching: PersonalNameMatch,
    cursor: Option<String>,
    limit: Option<i64>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use exec_domain::store::tasks::AppearancePatch;

    #[test]
    fn identity_payloads_refuse_owner_fields_and_preserve_patch_intent() {
        assert!(
            decode::<Get>(serde_json::json!({"conversation_id":"c", "user_id":"other"})).is_err()
        );
        assert!(
            decode::<Update>(serde_json::json!({"conversation_id":"c", "patch":{"extra":1}}))
                .is_err()
        );
        for (patch, expected) in [
            (serde_json::json!({}), AppearancePatch::Unchanged),
            (
                serde_json::json!({"appearance":null}),
                AppearancePatch::Reset,
            ),
            (
                serde_json::json!({"appearance":"mint"}),
                AppearancePatch::Set("mint".into()),
            ),
        ] {
            let args: Update =
                decode(serde_json::json!({"conversation_id":"c", "patch":patch})).unwrap();
            assert_eq!(args.patch.appearance, expected);
        }
        assert!(decode::<Page>(serde_json::json!({"match":"fuzzy"})).is_err());
        assert!(decode::<Update>(
            serde_json::json!({"conversation_id":"c", "patch":{"title":null}})
        )
        .is_err());
    }

    #[test]
    fn personal_engine_payload_cannot_choose_an_owner_or_another_thread() {
        for extra in ["user_id", "thread_id"] {
            let mut value =
                serde_json::json!({"conversation_id":"bot","harness_id":"codex","model_id":null});
            value[extra] = "foreign".into();
            assert!(decode::<personal_engine::PersonalEngineUpdate>(value).is_err());
        }
        let request: personal_engine::PersonalEngineUpdate = decode(serde_json::json!({
            "conversation_id":"bot","harness_id":"codex","model_id":null,
        }))
        .unwrap();
        assert!(request.model_id.is_none());
    }
}

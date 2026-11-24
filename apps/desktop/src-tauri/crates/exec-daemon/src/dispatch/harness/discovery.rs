use exec_domain::harness_host::runtime::operations;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::{decode, to_json};
use crate::services::Services;

pub(super) fn inventory(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: InventoryArgs = decode(payload)?;
    let result = services
        .runtime
        .block_on(operations::discovery::harness_inventory(
            services.harness.clone(),
            user_id,
            args.harness_id,
        ))?;
    let mut value = to_json(&result)?;
    if let Some(items) = value
        .get_mut("items")
        .and_then(serde_json::Value::as_array_mut)
    {
        for item in items {
            let eligible = item
                .get("harnessId")
                .and_then(serde_json::Value::as_str)
                .is_some_and(exec_domain::sessions::requirements::supports_exec_mcp);
            item["supportsLoops"] = serde_json::json!(eligible);
        }
    }
    Ok(value)
}

pub(super) fn models(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: ModelsArgs = decode(payload)?;
    let result = match (args.thread_id, args.repository_id) {
        (Some(thread), None) => services
            .runtime
            .block_on(operations::discovery::harness_models(
                services.harness.clone(),
                services.tasks.clone(),
                user_id,
                thread,
                args.harness_id,
            )),
        (None, Some(repository)) => {
            services
                .runtime
                .block_on(operations::discovery::harness_models_for_repository(
                    services.harness.clone(),
                    user_id,
                    repository,
                    args.harness_id,
                ))
        }
        (None, None) => services
            .runtime
            .block_on(operations::discovery::harness_models_unscoped(
                services.harness.clone(),
                services.tasks.clone(),
                user_id,
                args.harness_id,
            )),
        _ => Err(ServiceError::new(
            "invalid_request",
            "Choose one Project or workspace.",
            false,
        )),
    }?;
    to_json(&result)
}

pub(super) fn transcript_integrity(
    services: &Services,
    user_id: String,
) -> Result<serde_json::Value, ServiceError> {
    to_json(
        &services
            .runtime
            .block_on(operations::diagnostics::harness_transcript_integrity(
                services.harness.clone(),
                user_id,
            ))?,
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct InventoryArgs {
    harness_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ModelsArgs {
    thread_id: Option<String>,
    repository_id: Option<String>,
    harness_id: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn models_without_thread_or_repository_use_the_discovery_directory() {
        let root = tempfile::tempdir().unwrap();
        let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
        let sibling = daemon.services.private_roots.work_scopes.parent().unwrap();
        std::fs::write(sibling.join("model-discovery"), b"not a directory").unwrap();

        // A blocked discovery directory proves the unscoped route was reached without starting a provider.
        let result = models(
            &daemon.services,
            "user-1".into(),
            serde_json::json!({"harness_id": "codex"}),
        );
        assert_eq!(result.unwrap_err().code, ServiceError::internal().code);
    }
}

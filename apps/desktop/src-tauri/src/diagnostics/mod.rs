//! Generated cross-runtime diagnostic contract types.
//!
//! Core-host and sidecar recorders consume this generated contract through the
//! desktop-owned private diagnostics directory. Keeping the desktop binding in
//! its own module makes schema drift fail at compilation without weakening the
//! isolated fatal-record crate's dependency allowlist.

#![allow(
    dead_code,
    clippy::clone_on_copy,
    clippy::derivable_impls,
    clippy::enum_variant_names,
    clippy::large_enum_variant
)]

include!(concat!(
    env!("OUT_DIR"),
    "/diagnostics_contract.generated.rs"
));
include!("contract_version.generated.rs");

#[cfg(test)]
mod tests {
    use super::RequestCompletedEvent;

    #[test]
    fn generated_v1_type_decodes_the_committed_api_golden() {
        let value: RequestCompletedEvent = serde_json::from_str(include_str!(
            "../../../../../packages/core/test/golden/observability/api-request-completed.v1.json"
        ))
        .expect("canonical v1 golden must decode through generated Rust types");

        assert_eq!(value.kind, "request.completed");
        assert_eq!(value.schema_version, 1);
        assert_eq!(value.resource.service_name, "exec.api");
    }
}

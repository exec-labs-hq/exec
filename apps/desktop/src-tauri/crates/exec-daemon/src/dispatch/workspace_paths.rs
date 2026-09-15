//! Visible workspace-root defaults.

use exec_domain::paths::RepositoryDefaults;
use exec_domain::reliability::ServiceError;

use super::support::{to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    name == "get_repository_defaults"
}

pub(super) fn dispatch(
    services: &Services,
    _context: &RequestContext,
    name: &str,
    _payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "get_repository_defaults" => to_json(&RepositoryDefaults {
            repositories_root: services
                .visible_roots
                .repositories
                .to_string_lossy()
                .into_owned(),
        }),
        other => Err(unsupported(other)),
    }
}

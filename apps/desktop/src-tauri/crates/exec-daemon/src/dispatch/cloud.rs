//! Organization API operations authenticated by the native-session authority.

#[path = "cloud_loops.rs"]
mod cloud_loops;
#[path = "organizations.rs"]
mod organizations;
#[path = "plans.rs"]
mod plans;

use exec_domain::reliability::ServiceError;

use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    cloud_loops::supports(name) || organizations::supports(name) || plans::supports(name)
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    if cloud_loops::supports(name) {
        cloud_loops::dispatch(services, context, name, payload)
    } else if organizations::supports(name) {
        organizations::dispatch(services, context, name, payload)
    } else if plans::supports(name) {
        plans::dispatch(services, context, name, payload)
    } else {
        Err(super::support::unsupported(name))
    }
}

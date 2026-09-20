//! Organization API operations authenticated by the native-session authority.

#[path = "cloud_goals.rs"]
mod cloud_goals;
#[path = "organizations.rs"]
mod organizations;
#[path = "plans.rs"]
mod plans;

use exec_domain::reliability::ServiceError;

use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    cloud_goals::supports(name) || organizations::supports(name) || plans::supports(name)
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    if cloud_goals::supports(name) {
        cloud_goals::dispatch(services, context, name, payload)
    } else if organizations::supports(name) {
        organizations::dispatch(services, context, name, payload)
    } else if plans::supports(name) {
        plans::dispatch(services, context, name, payload)
    } else {
        Err(super::support::unsupported(name))
    }
}

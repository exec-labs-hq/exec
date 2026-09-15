//! Narrow host capabilities consumed by portable execution code.

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::EventSink;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VerifiedPrincipal {
    pub user_id: String,
    pub organization_id: Option<String>,
    pub organization_role: Option<String>,
}

pub trait PrincipalProvider: Send + Sync {
    fn current_principal(&self) -> Option<VerifiedPrincipal>;
}

pub trait Clock: Send + Sync {
    fn now_millis(&self) -> i64;
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn now_millis(&self) -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis().try_into().unwrap_or(i64::MAX))
            .unwrap_or(0)
    }
}

/// Portable execution capabilities for the active domain slice.
///
/// This is deliberately not a service locator. Callers can access only the
/// named capabilities required by the operation they are executing.
pub struct AppContext {
    principal: Arc<dyn PrincipalProvider>,
    events: Arc<dyn EventSink>,
    clock: Arc<dyn Clock>,
}

impl AppContext {
    pub fn new(
        principal: Arc<dyn PrincipalProvider>,
        events: Arc<dyn EventSink>,
        clock: Arc<dyn Clock>,
    ) -> Self {
        Self {
            principal,
            events,
            clock,
        }
    }

    pub fn principal(&self) -> &dyn PrincipalProvider {
        self.principal.as_ref()
    }

    pub fn events(&self) -> Arc<dyn EventSink> {
        self.events.clone()
    }

    pub fn clock(&self) -> Arc<dyn Clock> {
        self.clock.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::NullEventSink;

    struct FixedClock(i64);

    impl Clock for FixedClock {
        fn now_millis(&self) -> i64 {
            self.0
        }
    }

    struct StaticPrincipal(Option<VerifiedPrincipal>);

    impl PrincipalProvider for StaticPrincipal {
        fn current_principal(&self) -> Option<VerifiedPrincipal> {
            self.0.clone()
        }
    }

    #[test]
    fn context_exposes_verified_principal_and_testable_clock_only() {
        let context = AppContext::new(
            Arc::new(StaticPrincipal(Some(VerifiedPrincipal {
                user_id: "user-1".to_owned(),
                organization_id: Some("org-1".to_owned()),
                organization_role: Some("admin".to_owned()),
            }))),
            Arc::new(NullEventSink),
            Arc::new(FixedClock(42)),
        );

        assert_eq!(context.clock().now_millis(), 42);
        assert_eq!(
            context.principal().current_principal(),
            Some(VerifiedPrincipal {
                user_id: "user-1".to_owned(),
                organization_id: Some("org-1".to_owned()),
                organization_role: Some("admin".to_owned()),
            })
        );
    }
}

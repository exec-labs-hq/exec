//! Ephemeral native authority, rechecked after asynchronous preparation and credential reads.
use std::sync::Arc;

#[derive(Clone)]
pub struct UserMcpCaller(Arc<dyn Fn() -> bool + Send + Sync>);
impl UserMcpCaller {
    /// Constructed only by the authenticated native dispatcher, never deserialized.
    pub fn new(check: impl Fn() -> bool + Send + Sync + 'static) -> Self {
        Self(Arc::new(check))
    }
    pub(super) fn valid(&self) -> bool {
        (self.0)()
    }
}

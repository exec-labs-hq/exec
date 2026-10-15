//! One serve lifetime owns the authoritative admitted-session retirement.
use crate::Registry;
use std::sync::Arc;

pub(crate) struct AdmissionGuard {
    registry: Arc<Registry>,
    session: String,
}
impl AdmissionGuard {
    pub(crate) fn new(registry: Arc<Registry>, session: String) -> Self {
        Self { registry, session }
    }
}
impl Drop for AdmissionGuard {
    fn drop(&mut self) {
        self.registry.session_ended(&self.session);
    }
}

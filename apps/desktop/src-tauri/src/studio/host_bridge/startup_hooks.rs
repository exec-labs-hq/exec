use super::*;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum StartupPoint {
    BeforeSpawn,
    Retained,
}
pub(super) type StartupHook = Arc<dyn Fn(StartupPoint, Option<Arc<Connection>>) + Send + Sync>;

impl HostBridge {
    pub(super) fn observe_startup(&self, point: StartupPoint, connection: Option<Arc<Connection>>) {
        let hook = self
            .startup_hook
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        if let Some(hook) = hook {
            hook(point, connection);
        }
    }
}

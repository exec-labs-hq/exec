//! Application wiring; subsystem behavior remains in its owning modules.
mod bootstrap;
mod invoke;

pub(crate) fn run() {
    bootstrap::run();
}

#[cfg(test)]
mod tests {
    /// Contracts 13.0: both cloud senders read `Arc<CloudApiClient>` from state, so boot must register it.
    /// Without the registration every cloud call fails with `cloud_unavailable` before any request is made.
    #[test]
    fn boot_registers_the_shared_cloud_client() {
        let bootstrap = include_str!("bootstrap.rs");
        assert!(
            bootstrap.contains("crate::cloud_api::register_client(app)"),
            "boot never registers the cloud client, so every desktop cloud call is cloud_unavailable"
        );
    }
}

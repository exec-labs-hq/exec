//! Headless SSH runner identity, Go lease renewal, and `ssh-stdio` bridge.

pub mod enrollment;
mod enrollment_file;
#[cfg(test)]
mod enrollment_tests;
pub mod identity;
pub mod lease_manager;
mod runtime_fence;
#[cfg(test)]
mod runtime_fence_test_support;
pub(crate) use runtime_fence::RunnerWorkloads;
pub mod ssh_bridge;
pub mod stdio;
#[cfg(test)]
mod tests;

use std::path::Path;
use std::sync::Arc;

use crate::accounts::AccountAuthority;
use crate::capabilities::SessionAuthority;

pub use enrollment::{claim_enrollment, renew_enrollment, PersistedEnrollment, RenewError};
pub use identity::{verify_ed25519_base64, RunnerIdentity};
pub use lease_manager::RunnerLeaseManager;
pub use ssh_bridge::{bridge_ssh_stdio, SshReadyPreamble};
pub use stdio::{build_status, try_dispatch_cli, RunnerStatusOutput};

pub fn enrollment_api_url(data_root: &Path) -> Option<String> {
    PersistedEnrollment::load(data_root)
        .ok()
        .flatten()
        .filter(|e| !e.revoked)
        .map(|e| e.api_base_url)
}

pub fn is_headless_runner(data_root: &Path, explicit_flag: bool) -> bool {
    explicit_flag
        || cfg!(not(target_os = "macos"))
        || std::env::var("EXECD_HEADLESS").ok().as_deref() == Some("1")
        || data_root.join("runner").join("enrollment.json").exists()
}

pub fn repair_headless_skills(services: &crate::services::Services) {
    if services.headless_runner {
        let _ = std::fs::create_dir_all(services.home_root.join(".agents"));
        let _ = std::fs::create_dir_all(services.home_root.join(".claude"));
        exec_domain::orchestration::skills::repair(
            &services.store,
            &services.home_root,
            services.now_ms(),
        );
    }
}

pub(crate) fn attach_on_boot(
    headless: bool,
    data_root: &Path,
    start_background_services: bool,
    session: Arc<SessionAuthority>,
    accounts: Arc<AccountAuthority>,
    workloads: RunnerWorkloads,
) -> Option<Arc<RunnerLeaseManager>> {
    if !headless {
        return None;
    }
    let runtime = workloads.runtime.clone();
    let mgr = RunnerLeaseManager::attach(data_root, session, accounts, workloads)?;
    if start_background_services {
        mgr.spawn_background(&runtime);
    }
    Some(mgr)
}

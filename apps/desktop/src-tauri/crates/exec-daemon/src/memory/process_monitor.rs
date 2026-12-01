//! Weakly owned post-boot recovery loop for exec-memoryd.

use std::sync::Weak;
use std::time::Duration;

use super::process::MemorySupervisor;

const HEALTHY_POLL: Duration = Duration::from_millis(100);
const RETRY_INITIAL: Duration = Duration::from_millis(100);
const RETRY_MAX: Duration = Duration::from_secs(2);

pub(super) fn spawn(
    runtime: &tokio::runtime::Handle,
    supervisor: Weak<MemorySupervisor>,
) -> tokio::task::JoinHandle<()> {
    runtime.spawn(async move {
        let mut retry_delay = RETRY_INITIAL;
        loop {
            let Some(supervisor) = supervisor.upgrade() else {
                break;
            };
            if supervisor.stop_requested() {
                supervisor.clear_monitor_started();
                break;
            }
            if supervisor.is_child_running() {
                drop(supervisor);
                tokio::time::sleep(HEALTHY_POLL).await;
                continue;
            }

            let restarted = supervisor.start_once().await.is_ok();
            if supervisor.stop_requested() {
                supervisor.clear_monitor_started();
                break;
            }
            drop(supervisor);
            let delay = if restarted {
                retry_delay = RETRY_INITIAL;
                HEALTHY_POLL
            } else {
                let delay = retry_delay;
                retry_delay = (retry_delay * 2).min(RETRY_MAX);
                delay
            };
            tokio::time::sleep(delay).await;
        }
    })
}

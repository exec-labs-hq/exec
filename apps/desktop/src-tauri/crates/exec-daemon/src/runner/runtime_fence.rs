//! The owned runtime services that retire execution on runner authority loss.

use std::sync::Arc;

use exec_domain::harness_host::runtime::HarnessHostRuntime;
use exec_domain::pty::PtyManager;

use crate::remote_tools::computer::ComputerManager;
use crate::sandbox::SandboxManager;

pub(crate) struct RunnerWorkloads {
    pub(crate) harness: Arc<HarnessHostRuntime>,
    pub(crate) ptys: Arc<PtyManager>,
    pub(crate) sandbox: Arc<SandboxManager>,
    pub(crate) computer: Arc<ComputerManager>,
    pub(crate) runtime: tokio::runtime::Handle,
}

#[derive(Clone, Copy)]
pub(super) enum RuntimeLoss {
    Expired,
    Revoked,
    Replaced,
    Unavailable,
}

impl RuntimeLoss {
    pub(super) fn reason(self) -> &'static str {
        match self {
            Self::Expired => "expired",
            Self::Revoked => "revoked",
            Self::Replaced => "replaced",
            Self::Unavailable => "unavailable",
        }
    }
}

impl RunnerWorkloads {
    pub(super) fn retire_account(&self, user_id: &str, loss: RuntimeLoss) {
        // Capture while the lease transition still owns admission. The blocking task
        // never looks up current leases or new resources by account alone.
        let terminals = self.ptys.prepare_account_retirement(user_id);
        let sandboxes = self.sandbox.prepare_account_retirement(user_id);
        let computer = self.computer.prepare_account_retirement(user_id);
        let reason = loss.reason();
        exec_runtime_metrics::inc(
            exec_runtime_metrics::SSH_RUNNER_RUNTIME_FENCES_TOTAL,
            &[("reason", reason)],
        );
        drop(self.runtime.spawn_blocking(move || {
            computer();
            let ptys_stopped = terminals();
            let sandboxes_stopped = sandboxes();
            if !ptys_stopped || !sandboxes_stopped {
                tracing::warn!(target: "runner", reason, ptys_stopped, sandboxes_stopped, "Runner workload teardown could not be fully confirmed");
            }
        }));
    }
}

//! `orchestration_delegate`: resolve each fresh item's role, then admit the call.

use super::sources::DelegationSettings;
use super::OrchestrationService;
use crate::orchestration::delegate::{DelegateReply, DispatchPolicy};
use crate::orchestration::delegate_item::DelegateItem;
use crate::orchestration::delegation_policy::{MAX_DELEGATION_DEPTH, MAX_WORKTREE_DEPTH};
use crate::orchestration::refusal::ServiceRefusal;
use crate::orchestration::role_resolver::{resolve_worker_spec, ResolveInput, RolePolicy};
use crate::store::orchestration::Audience;

#[derive(Debug, Clone)]
pub struct DelegateRequest {
    pub items: Vec<DelegateItem>,
    /// How many of the caller's children may run at once, up to 16.
    pub window: Option<u32>,
}

impl OrchestrationService {
    pub(super) fn dispatch_policy(
        &self,
        audience: &Audience,
        settings: &DelegationSettings,
    ) -> DispatchPolicy {
        DispatchPolicy {
            rsi_swarm_enabled: settings.rsi_swarm_enabled,
            machine_running_ceiling: settings.machine_running_ceiling,
            loaded_sessions: self.ports.sources.loaded_sessions(audience),
        }
    }

    /// Delegate the items of `request` for the agent behind `conversation_id`.
    ///
    /// Every refusal that needs no role comes first, and a call that repeats an
    /// earlier one returns its receipts without a role lookup, so a lost reply
    /// followed by the same call creates nothing even if a role was edited meanwhile.
    pub fn delegate(
        &self,
        conversation_id: &str,
        request: &DelegateRequest,
        now_ms: i64,
    ) -> Result<DelegateReply, ServiceRefusal> {
        self.ports.runtime.settle_workers();
        let audience = self.store.orchestration_audience(conversation_id)?;
        let settings = self.ports.sources.settings(&audience)?;
        let policy = self.dispatch_policy(&audience, &settings);
        let mut prepared = self.store.orchestration_delegate_prepare(
            conversation_id,
            &request.items,
            request.window,
            &policy,
        )?;
        if prepared.entries.iter().any(|e| e.replay.is_none()) {
            // Only a new start is refused. Work already delegated keeps running and a repeated call
            // still returns its receipts, so turning Swarm off never strands a half-finished run.
            if audience.swarm_off {
                return Err(ServiceRefusal::new("swarm_off"));
            }
            let directory = self.ports.sources.directory(&audience)?;
            let eligibility = self.ports.sources.eligibility(&audience)?;
            let role_policy = RolePolicy {
                delegation_enabled: settings.delegation_enabled,
                rsi_swarm_enabled: settings.rsi_swarm_enabled,
                max_depth: MAX_DELEGATION_DEPTH,
                max_worktree_depth: MAX_WORKTREE_DEPTH,
            };
            for entry in prepared.entries.iter_mut().filter(|e| e.replay.is_none()) {
                let resolved = resolve_worker_spec(&ResolveInput {
                    item_name: &entry.name,
                    role: entry.item.role.as_deref(),
                    spec: entry.item.spec.as_ref(),
                    agent: entry.item.agent.as_deref(),
                    isolation: entry.item.isolation,
                    base_commit_sha: entry.item.base_commit_sha.as_deref(),
                    caller: &prepared.facts,
                    policy: &role_policy,
                    directory: &directory,
                    eligibility: &eligibility,
                })
                .map_err(|error| error.into_refusal())?;
                entry.resolved = Some(resolved);
            }
        }
        let (reply, changed) = self.store.orchestration_delegate_admit(
            conversation_id,
            prepared.entries,
            request.window,
            &policy,
            now_ms,
        )?;
        if changed {
            self.announce_change(&prepared.caller.run_id);
        }
        self.ports.runtime.wake_engine();
        Ok(reply)
    }
}

//! The hub's authority over conversation capabilities, answered from the Store.

use std::sync::Arc;

use exec_domain::auth_session::AuthSessionPort;
use exec_domain::orchestration::types::OrchestrationAccess as StoredAccess;
use exec_domain::store::mcp_capabilities::ConversationScope as StoredScope;
use exec_domain::store::Store;
use exec_domain::Clock;
use exec_domain::SystemClock;
use exec_mcp_hub::{CapabilityAuthority, ConversationScope, OrchestrationAccess};

/// The hub knows no domain type, so the one place the two vocabularies meet is
/// a pair of exhaustive matches: a new access level cannot compile until both
/// sides decide what it means.
fn hub_access(access: StoredAccess) -> OrchestrationAccess {
    match access {
        StoredAccess::None => OrchestrationAccess::None,
        StoredAccess::Member => OrchestrationAccess::Member,
        StoredAccess::Delegate => OrchestrationAccess::Delegate,
        StoredAccess::Readback => OrchestrationAccess::Readback,
    }
}

fn stored_access(access: OrchestrationAccess) -> StoredAccess {
    match access {
        OrchestrationAccess::None => StoredAccess::None,
        OrchestrationAccess::Member => StoredAccess::Member,
        OrchestrationAccess::Delegate => StoredAccess::Delegate,
        OrchestrationAccess::Readback => StoredAccess::Readback,
    }
}

pub(crate) fn stored_scope(scope: &ConversationScope) -> StoredScope {
    StoredScope {
        user_id: scope.user_id.clone(),
        thread_id: scope.thread_id.clone(),
        conversation_id: scope.conversation_id.clone(),
        run_id: scope.run_id.clone(),
        orchestration: stored_access(scope.orchestration),
        capability_id: scope.capability_id.clone(),
    }
}

pub(crate) struct StoreAuthority {
    store: Arc<Store>,
    clock: Arc<SystemClock>,
    accounts: Arc<crate::accounts::AccountAuthority>,
    native: Option<Arc<crate::capabilities::SessionAuthority>>,
}

impl StoreAuthority {
    pub(crate) fn with_native_accounts(
        store: Arc<Store>,
        clock: Arc<SystemClock>,
        accounts: Arc<crate::accounts::AccountAuthority>,
        native: Arc<crate::capabilities::SessionAuthority>,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            clock,
            accounts,
            native: Some(native),
        })
    }

    fn lineage_current(&self, scope: &ConversationScope) -> bool {
        match self
            .store
            .conversation_external_session(&stored_scope(scope), self.clock.now_millis())
        {
            Ok(Some(lineage)) => {
                let principal = self.native.as_ref().and_then(|native| native.principal());
                self.accounts
                    .current_account()
                    .ok()
                    .flatten()
                    .is_some_and(|account| {
                        account.user_id == lineage.user_id
                            && account.epoch == lineage.account_epoch
                            && principal.as_ref().is_some_and(|principal| {
                                principal.user_id == lineage.user_id
                                    && principal.organization_id.as_deref().unwrap_or("")
                                        == lineage.organization_id
                            })
                    })
            }
            Ok(None) => true, // capability validity separately denies revoked external lineage
            Err(_) => false,
        }
    }

    #[cfg(test)]
    pub(crate) fn with_accounts(
        store: Arc<Store>,
        clock: Arc<SystemClock>,
        accounts: Arc<crate::accounts::AccountAuthority>,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            clock,
            accounts,
            native: None,
        })
    }

    #[cfg(test)]
    pub(crate) fn new(store: Arc<Store>, clock: Arc<SystemClock>) -> Arc<Self> {
        let accounts = crate::accounts::AccountAuthority::fixture(store.clone());
        let user: Option<String> = store.lock_connection().ok().and_then(|connection| {
            connection
                .query_row("SELECT id FROM users LIMIT 1", [], |row| row.get(0))
                .ok()
        });
        accounts.attest_fixture(user.as_deref());
        Self::with_accounts(store, clock, accounts)
    }
}

impl CapabilityAuthority for StoreAuthority {
    fn external_session_for_conversation(&self, scope: &ConversationScope) -> Option<String> {
        self.store
            .conversation_external_session(&stored_scope(scope), self.clock.now_millis())
            .ok()
            .flatten()
            .map(|session| session.session_id)
    }

    fn conversation_metadata(&self, scope: &ConversationScope) -> Option<(String, String)> {
        if !self.still_valid(scope) {
            return None;
        }
        let thread = self
            .store
            .active_repository_thread(&scope.user_id, &scope.thread_id)
            .ok()??;
        let project_id = thread.repository_id?;
        let checkout = match self
            .store
            .orchestration_isolated_workspace(&scope.user_id, &scope.conversation_id)
            .ok()?
        {
            Some(isolated) if isolated.thread_id == scope.thread_id => isolated.path,
            Some(_) => return None,
            None => thread.worktree_path,
        };
        let canonical = std::path::Path::new(&checkout).canonicalize().ok()?;
        canonical
            .is_dir()
            .then(|| (project_id, canonical.to_str().map(str::to_owned)))
            .and_then(|(project, path)| path.map(|path| (project, path)))
    }

    fn external_policy_for_conversation(
        &self,
        scope: &ConversationScope,
    ) -> Option<exec_mcp_protocol::external::ExternalPolicy> {
        match self
            .store
            .conversation_external_session(&stored_scope(scope), self.clock.now_millis())
        {
            Ok(Some(session)) => Some(session.policy),
            Ok(None) => None,
            Err(_) => Some(exec_mcp_protocol::external::ExternalPolicy::deny_all()),
        }
    }

    fn verify(&self, token: &str) -> Option<ConversationScope> {
        let stored = self
            .store
            .verify_conversation_capability(token, self.clock.now_millis())
            .ok()??;
        self.accounts.require(&stored.user_id).ok()?;
        let scope = ConversationScope {
            user_id: stored.user_id,
            thread_id: stored.thread_id,
            conversation_id: stored.conversation_id,
            run_id: stored.run_id,
            orchestration: hub_access(stored.orchestration),
            capability_id: stored.capability_id,
        };
        self.lineage_current(&scope).then_some(scope)
    }

    fn still_valid(&self, scope: &ConversationScope) -> bool {
        self.accounts.permits(&scope.user_id)
            && self.lineage_current(scope)
            && self
                .store
                .conversation_capability_valid(&stored_scope(scope), self.clock.now_millis())
    }

    fn permits_canvas_extension(&self, scope: &ConversationScope, writes: bool) -> bool {
        super::canvas_extension_scope::permits(&self.store, scope, writes)
    }

    fn permits_loop_run(&self, scope: &ConversationScope) -> bool {
        self.accounts.permits(&scope.user_id)
            && self
                .store
                .conversation_controls_loop_run(&stored_scope(scope), self.clock.now_millis())
    }

    fn unread_messages(&self, scope: &ConversationScope) -> Option<u64> {
        let peek = self
            .store
            .orchestration_peek(&scope.conversation_id)
            .ok()??;
        u64::try_from(peek.unread).ok()
    }
}

#[cfg(test)]
#[path = "authority_tests.rs"]
mod tests;

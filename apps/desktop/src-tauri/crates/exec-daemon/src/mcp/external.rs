//! External admission uses the native account and exact registered checkout on every recheck.
use crate::accounts::AccountAuthority;
use crate::capabilities::SessionAuthority;
use exec_domain::auth_session::{AccountLease, AuthSessionPort};
use exec_domain::store::mcp_clients::{ExternalSession, OpenExternalSession};
use exec_domain::store::Store;
use exec_domain::{Clock, SystemClock};
use exec_mcp_hub::ExternalScope;
use exec_mcp_protocol::external::{ExternalPolicy, ExternalRequest};
use sha2::{Digest, Sha256};
use std::sync::Arc;

pub(super) struct ExternalAuthority {
    store: Arc<Store>,
    clock: Arc<SystemClock>,
    accounts: Arc<AccountAuthority>,
    native: Arc<SessionAuthority>,
}

impl ExternalAuthority {
    pub(super) fn new(
        store: Arc<Store>,
        clock: Arc<SystemClock>,
        accounts: Arc<AccountAuthority>,
        native: Arc<SessionAuthority>,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            clock,
            accounts,
            native,
        })
    }

    pub(super) fn verify(&self, request: &ExternalRequest, token: &str) -> Option<ExternalScope> {
        let account = self.accounts.current_account().ok()??;
        let principal = self.native.principal()?;
        if principal.user_id != account.user_id {
            return None;
        }
        let request = open_request(request, token, account, self.clock.now_millis())?;
        let stored = self.store.open_external_session(request).ok()?;
        if !crate::remote_tools::custom_mcp::permits_external_client(
            &self.store,
            &stored.user_id,
            &stored.thread_id,
            stored.run_id.as_deref(),
            &stored.connection_id,
            &stored.session_id,
        ) {
            let _ = self
                .store
                .close_external_session(&stored.session_id, self.clock.now_millis());
            return None;
        }
        Some(scope(stored))
    }

    pub(super) fn awaiting_native(&self, request: &ExternalRequest, token: &str) -> bool {
        if self.native.principal().is_some() {
            return false;
        }
        let Ok(Some(account)) = self.accounts.current_account() else {
            return false;
        };
        let Some(request) = open_request(request, token, account, self.clock.now_millis()) else {
            return false;
        };
        if !request.requested_policy.has("canvas") && !request.requested_policy.has("video") {
            return false;
        }
        let Ok(grant) = self.store.verify_external_grant(&request) else {
            return false;
        };
        crate::remote_tools::custom_mcp::permits_external_client(
            &self.store,
            &grant.user_id,
            &grant.thread_id,
            None,
            &grant.connection_id,
            "",
        )
    }

    pub(super) fn valid(&self, expected: &ExternalScope) -> bool {
        let Ok(Some(account)) = self.accounts.current_account() else {
            return false;
        };
        let Some(principal) = self.native.principal() else {
            return false;
        };
        if account.user_id != expected.user_id
            || account.epoch != expected.account_epoch
            || principal.user_id != expected.user_id
        {
            return false;
        }
        let checkout_valid = self
            .store
            .active_repository_thread(&expected.user_id, &expected.thread_id)
            .ok()
            .flatten()
            .is_some_and(|thread| {
                thread.repository_id.as_deref() == Some(expected.project_id.as_str())
                    && std::path::Path::new(&thread.worktree_path)
                        .canonicalize()
                        .ok()
                        .is_some_and(|path| path.to_str() == Some(expected.workspace_path.as_str()))
            });
        if !checkout_valid {
            return false;
        }
        if !crate::remote_tools::custom_mcp::permits_external_client(
            &self.store,
            &expected.user_id,
            &expected.thread_id,
            expected.run_id.as_deref(),
            &expected.connection_id,
            &expected.session_id,
        ) {
            return false;
        }
        self.store
            .validate_external_session(
                &expected.session_id,
                &expected.user_id,
                expected.account_epoch,
                expected.grant_revision,
                self.clock.now_millis(),
            )
            .ok()
            .flatten()
            .is_some_and(|stored| {
                stored.connection_id == expected.connection_id
                    && stored.run_id == expected.run_id
                    && stored.expires_at_ms == expected.expires_at_ms
                    && stored.thread_id == expected.thread_id
                    && stored.project_id == expected.project_id
                    && stored.workspace_path == expected.workspace_path
                    && stored.policy == expected.policy
                    && std::path::Path::new(&stored.workspace_path)
                        .canonicalize()
                        .ok()
                        .is_some_and(|path| path.to_str() == Some(stored.workspace_path.as_str()))
            })
    }

    pub(super) fn ended(&self, scope: &ExternalScope) {
        // Domain closure marks the run's entire descendant tree for durable stop before releasing ownership.
        let _ = self
            .store
            .close_external_session(&scope.session_id, self.clock.now_millis());
    }
}

pub(super) fn open_request(
    request: &ExternalRequest,
    token: &str,
    account: AccountLease,
    now_ms: i64,
) -> Option<OpenExternalSession> {
    if token.is_empty()
        || token.len() > 256
        || !token.bytes().all(|b| b.is_ascii_graphic())
        || !request.valid()
    {
        return None;
    }
    Some(OpenExternalSession {
        connection_id: request.connection_id.clone(),
        credential_hash: credential_hash(token),
        user_id: account.user_id,
        account_epoch: account.epoch,
        workspace_path: request.workspace_path.clone(),
        requested_policy: ExternalPolicy {
            toolsets: request.toolsets.clone(),
            allow_write: !request.read_only,
            allow_external: !request.read_only,
            personal_memory: true,
        },
        now_ms,
    })
}

pub(crate) fn credential_hash(token: &str) -> String {
    format!("{:x}", Sha256::digest(token.as_bytes()))
}

fn scope(stored: ExternalSession) -> ExternalScope {
    ExternalScope {
        connection_id: stored.connection_id,
        user_id: stored.user_id,
        account_epoch: stored.account_epoch,
        grant_revision: stored.grant_revision,
        session_id: stored.session_id,
        thread_id: stored.thread_id,
        project_id: stored.project_id,
        workspace_path: stored.workspace_path,
        run_id: stored.run_id,
        policy: stored.policy,
        expires_at_ms: stored.expires_at_ms,
    }
}

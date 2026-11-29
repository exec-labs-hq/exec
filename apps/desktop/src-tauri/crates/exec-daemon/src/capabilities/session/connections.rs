//! Bounded registry of native local connections and the replies pinned to them.
use super::{CredentialReply, SessionControl};
use crate::wire::WireShellEffectResult;
use exec_domain::VerifiedPrincipal;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::oneshot;

pub(super) struct BoundConnection {
    pub(super) connection_id: String,
    pub(super) session_epoch: u64,
    pub(super) principal: Option<VerifiedPrincipal>,
    pub(super) controls: Arc<dyn SessionControl>,
    /// True when this channel answers credential and shell-effect requests.
    /// Passive local clients never do, so they must not receive or steal them.
    pub(super) responder: bool,
}

/// A reply slot pinned to the connection and epoch the request was sent to.
pub(super) struct Pending<T> {
    pub(super) connection_id: String,
    pub(super) epoch: u64,
    pub(super) sender: oneshot::Sender<T>,
}

pub(super) struct SessionState {
    pub(super) connections: Vec<BoundConnection>,
    pub(super) pending: HashMap<String, Pending<CredentialReply>>,
    pub(super) pending_effects: HashMap<String, Pending<WireShellEffectResult>>,
}

impl SessionState {
    /// The session authority: the newest signed-in responder shell, then the
    /// newest signed-in connection, then the newest responder, then the newest.
    pub(super) fn active(&self) -> Option<&BoundConnection> {
        let newest = |pred: &dyn Fn(&BoundConnection) -> bool| {
            self.connections.iter().rev().find(|c| pred(c))
        };
        newest(&|c| c.responder && c.principal.is_some())
            .or_else(|| newest(&|c| c.principal.is_some()))
            .or_else(|| newest(&|c| c.responder))
            .or_else(|| self.connections.last())
    }

    /// What pending waits depend on: changing it invalidates them.
    pub(super) fn identity(&self) -> Option<(Option<VerifiedPrincipal>, u64)> {
        self.active()
            .map(|c| (c.principal.clone(), c.session_epoch))
    }

    /// Where a credential or effect request goes: the signed-in authority.
    pub(super) fn target(&self) -> Option<(String, Arc<dyn SessionControl>, u64)> {
        self.active()
            .filter(|c| c.principal.is_some())
            .map(|c| (c.connection_id.clone(), c.controls.clone(), c.session_epoch))
    }

    /// Never the active shell: unsigned first, then passive, then oldest.
    pub(super) fn eviction_index(&self) -> usize {
        let keep = self.active().map(|c| c.connection_id.as_str());
        self.connections
            .iter()
            .enumerate()
            .filter(|(_, c)| Some(c.connection_id.as_str()) != keep)
            .min_by_key(|(index, c)| (c.principal.is_some(), c.responder, *index))
            .map_or(0, |(index, _)| index)
    }

    pub(super) fn drop_pending_for(&mut self, connection_id: &str) {
        self.pending.retain(|_, p| p.connection_id != connection_id);
        self.pending_effects
            .retain(|_, p| p.connection_id != connection_id);
    }

    pub(super) fn cancel_pending(&mut self) {
        self.pending.clear();
        self.pending_effects.clear();
    }

    /// True while the exact connection is still signed in at this epoch.
    pub(super) fn is_current(&self, connection_id: &str, epoch: u64) -> bool {
        self.connections.iter().any(|c| {
            c.connection_id == connection_id && c.session_epoch == epoch && c.principal.is_some()
        })
    }
}

impl super::SessionAuthority {
    pub(crate) fn for_user_event_connections(
        &self,
        user_id: &str,
        mut publish: impl FnMut(&str, u64),
    ) {
        for entry in &super::lock(&self.state).connections {
            if entry
                .principal
                .as_ref()
                .is_some_and(|principal| principal.user_id == user_id)
            {
                publish(&entry.connection_id, entry.session_epoch);
            }
        }
    }

    pub(crate) fn permits_user_event(
        &self,
        connection_id: &str,
        user_id: &str,
        epoch: u64,
    ) -> bool {
        super::lock(&self.state).connections.iter().any(|entry| {
            entry.connection_id == connection_id
                && entry.session_epoch == epoch
                && entry
                    .principal
                    .as_ref()
                    .is_some_and(|principal| principal.user_id == user_id)
        })
    }
}

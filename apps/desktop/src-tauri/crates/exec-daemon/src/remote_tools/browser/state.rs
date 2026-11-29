//! Lease-owned Browser sessions and live project localhost grants.
//!
//! A session key (a conversation, or the hub session for terminals) lives while at
//! least one hub session holds a lease on it, and the last release retires its tabs.
//! Dev-server port grants live per project and are never copied into a session,
//! so a revoke is seen by the next request of every conversation.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use super::egress::loopback_port;
use super::grants::PortGrants;
use super::tools::sanitize_key;
use super::{BrowserSession, RemoteTab};
use crate::remote_tools::CallerScope;

#[cfg(test)]
mod tests;

#[derive(Default)]
pub(super) struct BrowserState {
    pub sessions: BTreeMap<String, BrowserSession>,
    leases: BTreeMap<String, BTreeSet<String>>,
}

impl BrowserState {
    pub fn acquire(&mut self, key: &str, hub_session: &str) {
        self.leases
            .entry(key.to_owned())
            .or_default()
            .insert(hub_session.to_owned());
    }

    /// Drops every lease `hub_session` holds; returns the sessions that lost their last lease.
    pub fn release(&mut self, hub_session: &str) -> Vec<(String, BrowserSession)> {
        let held: Vec<String> = self
            .leases
            .iter()
            .filter(|(_, owners)| owners.contains(hub_session))
            .map(|(key, _)| key.clone())
            .collect();
        let mut ended = Vec::new();
        for key in held {
            let Some(owners) = self.leases.get_mut(&key) else {
                continue;
            };
            owners.remove(hub_session);
            if !owners.is_empty() {
                continue;
            }
            self.leases.remove(&key);
            if let Some(session) = self.sessions.remove(&key) {
                ended.push((key, session));
            }
        }
        ended
    }

    pub fn take_revoked_tabs(
        &mut self,
        changed: &CallerScope,
        grants: &PortGrants,
    ) -> Vec<RemoteTab> {
        let mut taken = Vec::new();
        for session in self.sessions.values_mut() {
            let Some(scope) = session.scope.as_ref() else {
                continue;
            };
            if scope.user_id != changed.user_id || scope.project_id != changed.project_id {
                continue;
            }
            let allowed = |port| grants.allowed(scope, port);
            let revoked: Vec<u32> = session
                .tabs
                .iter()
                .filter(|(_, tab)| {
                    loopback_port(&tab.url).is_some_and(|p| !allowed(p))
                        || tab
                            .driver
                            .as_ref()
                            .is_some_and(|driver| driver.used_revoked_port(&allowed))
                })
                .map(|(number, _)| *number)
                .collect();
            taken.extend(revoked.iter().filter_map(|n| session.tabs.remove(n)));
            if session
                .active_tab
                .is_some_and(|n| !session.tabs.contains_key(&n))
            {
                session.active_tab = session.tabs.keys().next().copied();
            }
        }
        taken
    }
}

/// Chromium shutdown waits on the child process, so it never runs under the state lock
/// or on a hub thread. Dropping a tab kills its browser process group and temp profile.
pub(super) fn retire_tabs(tabs: Vec<RemoteTab>) {
    if tabs.is_empty() {
        return;
    }
    for tab in &tabs {
        let _ = fs::remove_file(&tab.screenshot_path);
    }
    let _ = std::thread::Builder::new()
        .name("browser-retire".to_owned())
        .spawn(move || drop(tabs));
}

pub(super) fn retire_session(storage_root: &Path, key: &str, session: BrowserSession) {
    let dir = sanitize_key(key);
    if !dir.is_empty() {
        let _ = fs::remove_dir_all(storage_root.join(dir));
    }
    retire_tabs(session.tabs.into_values().collect());
}

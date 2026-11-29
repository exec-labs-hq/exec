//! Live project and conversation localhost grants shared with the egress listener.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;

use tokio::sync::watch;

use crate::remote_tools::CallerScope;

type ScopeKey = (String, String, Option<String>);

pub(super) struct PortGrants {
    entries: Mutex<BTreeMap<ScopeKey, BTreeSet<u16>>>,
    changed: watch::Sender<()>,
}

impl Default for PortGrants {
    fn default() -> Self {
        Self {
            entries: Mutex::default(),
            changed: watch::Sender::new(()),
        }
    }
}

impl PortGrants {
    pub fn set(&self, scope: &CallerScope, port: u16, allow: bool) {
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let key = key(scope, scope.conversation_id.as_deref());
        if allow {
            entries.entry(key).or_default().insert(port);
        } else if let Some(ports) = entries.get_mut(&key) {
            ports.remove(&port);
            if ports.is_empty() {
                entries.remove(&key);
            }
        }
        drop(entries);
        self.changed.send_replace(());
    }

    pub fn allowed(&self, scope: &CallerScope, port: u16) -> bool {
        self.with_ports(scope, |project, conversation| {
            project.contains(&port) || conversation.contains(&port)
        })
    }

    pub fn effective(&self, scope: &CallerScope) -> Vec<u16> {
        self.with_ports(scope, |project, conversation| {
            project.union(conversation).copied().collect()
        })
    }

    pub fn subscribe(&self) -> watch::Receiver<()> {
        self.changed.subscribe()
    }

    fn with_ports<T>(
        &self,
        scope: &CallerScope,
        read: impl FnOnce(&BTreeSet<u16>, &BTreeSet<u16>) -> T,
    ) -> T {
        let empty = BTreeSet::new();
        let entries = self
            .entries
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let project = entries.get(&key(scope, None)).unwrap_or(&empty);
        let conversation = scope
            .conversation_id
            .as_deref()
            .and_then(|conversation| entries.get(&key(scope, Some(conversation))))
            .unwrap_or(&empty);
        read(project, conversation)
    }
}

fn key(scope: &CallerScope, conversation: Option<&str>) -> ScopeKey {
    (
        scope.user_id.clone(),
        scope.project_id.clone(),
        conversation.map(str::to_owned),
    )
}

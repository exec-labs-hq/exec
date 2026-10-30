//! Which provider owns which tool, and who to tell when that changes.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, RwLock, Weak};

use exec_mcp_protocol::jsonrpc;
use exec_mcp_protocol::tool::ToolDescriptor;
use serde_json::{json, Value};

use crate::limits::lock;
use crate::outbox::Outbox;
use crate::provider::{Principal, Provider};

mod admissions;
mod lifecycle;
pub use admissions::SessionMetadata;

#[cfg(test)]
mod tests;

/// The single catalog of tools. Tool names are unique across providers.
#[derive(Default)]
pub struct Registry {
    state: RwLock<State>,
    sessions: Mutex<Vec<Weak<Outbox>>>,
}

#[derive(Default)]
struct State {
    providers: HashMap<String, Entry>,
    admissions: admissions::Admissions,
    /// tool name -> owning provider id; ordered so listings are stable.
    owners: BTreeMap<String, String>,
}

struct Entry {
    provider: Arc<dyn Provider>,
    tools: HashMap<String, ToolDescriptor>,
}

impl Registry {
    /// Add or replace a provider. The whole catalog is refused if any tool is
    /// malformed or already owned by a different provider, so a registration
    /// is all or nothing and never half-shadows another provider's tools.
    pub fn register(&self, provider: Arc<dyn Provider>) -> Result<(), String> {
        let id = provider.id().to_owned();
        let mut tools = HashMap::new();
        for tool in provider.catalog() {
            tool.validate()?;
            if tools.insert(tool.name.clone(), tool).is_some() {
                return Err(format!("provider '{id}' declares a tool twice"));
            }
        }
        let replay = {
            let mut state = self
                .state
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(name) = tools
                .keys()
                .find(|name| state.owners.get(*name).is_some_and(|owner| *owner != id))
            {
                return Err(format!("tool '{name}' already belongs to another provider"));
            }
            state.remove(&id);
            for name in tools.keys() {
                state.owners.insert(name.clone(), id.clone());
            }
            state.providers.insert(
                id,
                Entry {
                    provider: provider.clone(),
                    tools,
                },
            );
            state.admissions.snapshot()
        };
        self.replay_sessions(&provider, replay);
        self.announce();
        Ok(())
    }

    /// Remove `provider`, but only if it is still the registered instance, so
    /// a late disconnect of an old instance never removes its replacement.
    pub fn unregister(&self, provider: &Arc<dyn Provider>) {
        let removed = {
            let mut state = self
                .state
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let current = state
                .providers
                .get(provider.id())
                .is_some_and(|entry| Arc::ptr_eq(&entry.provider, provider));
            if current {
                state.remove(provider.id());
            }
            current
        };
        if removed {
            self.announce();
        }
    }

    /// Whether a provider with this id is registered now.
    pub fn has_provider(&self, id: &str) -> bool {
        self.state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .providers
            .contains_key(id)
    }

    pub(crate) fn resolve(&self, tool: &str) -> Option<(Arc<dyn Provider>, ToolDescriptor)> {
        let state = self
            .state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let entry = state.providers.get(state.owners.get(tool)?)?;
        Some((entry.provider.clone(), entry.tools.get(tool)?.clone()))
    }

    /// The tools `principal` may see: the one place visibility is decided.
    pub(crate) fn listing_for(
        &self,
        principal: &Principal,
        authority: Option<&dyn crate::CapabilityAuthority>,
    ) -> Vec<Value> {
        let state = self
            .state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state
            .owners
            .iter()
            .filter_map(|(name, owner)| state.providers.get(owner)?.tools.get(name))
            .filter(|tool| {
                crate::dispatch_policy::permits_with_authority(principal, tool, authority)
            })
            .map(ToolDescriptor::to_listing)
            .collect()
    }

    /// Every provider's guidance for `principal`, in a stable order.
    pub(crate) fn instructions(&self, principal: &Principal) -> Vec<String> {
        let state = self
            .state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut ids: Vec<_> = state.providers.keys().collect();
        ids.sort();
        ids.into_iter()
            .filter_map(|id| {
                state
                    .providers
                    .get(id)?
                    .provider
                    .instructions_for(principal)
            })
            .collect()
    }

    pub(crate) fn watch(&self, session: &Arc<Outbox>) {
        let mut sessions = lock(&self.sessions);
        sessions.retain(|session| session.strong_count() > 0);
        sessions.push(Arc::downgrade(session));
    }

    /// Tell every initialized session the tool list changed. Only enqueues.
    fn announce(&self) {
        let live: Vec<Arc<Outbox>> = {
            let mut sessions = lock(&self.sessions);
            sessions.retain(|session| session.strong_count() > 0);
            sessions.iter().filter_map(Weak::upgrade).collect()
        };
        for session in live {
            session.notify(jsonrpc::notification(
                "notifications/tools/list_changed",
                json!({}),
            ));
        }
    }
}

impl State {
    fn remove(&mut self, id: &str) {
        if let Some(entry) = self.providers.remove(id) {
            for name in entry.tools.keys() {
                self.owners.remove(name);
            }
        }
    }
}

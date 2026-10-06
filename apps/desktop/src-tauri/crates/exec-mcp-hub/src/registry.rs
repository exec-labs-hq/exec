//! Which provider owns which tool, and who to tell when that changes.

use std::collections::{BTreeMap, HashMap};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Mutex, RwLock, Weak};

use exec_mcp_protocol::jsonrpc;
use exec_mcp_protocol::tool::ToolDescriptor;
use serde_json::{json, Value};

use crate::limits::lock;
use crate::outbox::Outbox;
use crate::provider::{Principal, Provider};

/// The single catalog of tools. Tool names are unique across providers.
#[derive(Default)]
pub struct Registry {
    state: RwLock<State>,
    sessions: Mutex<Vec<Weak<Outbox>>>,
}

#[derive(Default)]
struct State {
    providers: HashMap<String, Entry>,
    /// tool name -> owning provider id; ordered so listings are stable.
    owners: BTreeMap<String, String>,
}

struct Entry {
    provider: Arc<dyn Provider>,
    tools: HashMap<String, ToolDescriptor>,
    instructions: Option<String>,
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
        {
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
            let instructions = provider.instructions();
            state.providers.insert(
                id,
                Entry {
                    provider,
                    tools,
                    instructions,
                },
            );
        }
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
    pub(crate) fn listing_for(&self, principal: &Principal) -> Vec<Value> {
        let state = self
            .state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state
            .owners
            .iter()
            .filter_map(|(name, owner)| state.providers.get(owner)?.tools.get(name))
            .filter(|tool| crate::dispatch::permits(principal, tool))
            .map(ToolDescriptor::to_listing)
            .collect()
    }

    /// Every provider's guidance, in a stable order.
    pub(crate) fn instructions(&self) -> Vec<String> {
        let state = self
            .state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut ids: Vec<_> = state.providers.keys().collect();
        ids.sort();
        ids.into_iter()
            .filter_map(|id| state.providers.get(id)?.instructions.clone())
            .collect()
    }

    /// Tell every provider `session` started. The lock is released first, and a
    /// provider that panics is contained, so neither can stall the others.
    pub(crate) fn session_started(
        &self,
        session: &str,
        project_id: Option<&str>,
        workspace_path: Option<&str>,
        harness_id: Option<&str>,
    ) {
        let providers: Vec<Arc<dyn Provider>> = self
            .state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .providers
            .values()
            .map(|entry| entry.provider.clone())
            .collect();
        for provider in providers {
            let _ = catch_unwind(AssertUnwindSafe(|| {
                provider.session_started(session, project_id, workspace_path, harness_id)
            }));
        }
    }

    /// Tell every provider `session` ended. The lock is released first, and a
    /// provider that panics is contained, so neither can stall the others.
    pub(crate) fn session_ended(&self, session: &str) {
        let providers: Vec<Arc<dyn Provider>> = self
            .state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .providers
            .values()
            .map(|entry| entry.provider.clone())
            .collect();
        for provider in providers {
            let _ = catch_unwind(AssertUnwindSafe(|| provider.session_ended(session)));
        }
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

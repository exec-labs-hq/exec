//! Per-principal operation lifecycle delivery.
//!
//! Operation ids are intentionally opaque, but an opaque id is not an access
//! grant. This registry keeps a separate bounded manager per user and emits
//! lifecycle events only to the initiating subscriber.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use exec_domain::event_sink::{EventScope, EventSink};
use exec_domain::operation::{
    OperationKind, OperationManager, OperationSnapshot, OperationState, Operations,
    StartedOperation,
};
use exec_domain::reliability::ServiceError;
use exec_domain::SubscriberId;

use crate::wire_sink::DaemonEventSink;

pub struct DaemonOperationRegistry {
    managers: Mutex<HashMap<String, Arc<OperationManager>>>,
    events: Arc<DaemonEventSink>,
}

impl DaemonOperationRegistry {
    pub fn new(events: Arc<DaemonEventSink>) -> Arc<Self> {
        Arc::new(Self {
            managers: Mutex::new(HashMap::new()),
            events,
        })
    }

    pub fn for_request(&self, user_id: &str, subscriber_id: &str) -> Arc<dyn Operations> {
        Arc::new(OwnedOperations {
            manager: self.manager_for(user_id),
            subscriber_id: SubscriberId::from_authorized_host_id(subscriber_id.to_owned()),
            events: self.events.clone(),
        })
    }

    pub fn get(
        &self,
        user_id: &str,
        operation_id: &str,
    ) -> Result<Option<OperationSnapshot>, ServiceError> {
        self.manager_for(user_id).get(operation_id)
    }

    pub(crate) fn has_active_other_than(&self, user: &str, operation_id: &str) -> bool {
        self.manager_for(user)
            .has_active_other_than(operation_id)
            .unwrap_or(true)
    }

    pub fn cancel(
        &self,
        user_id: &str,
        operation_id: &str,
        subscriber_id: &str,
    ) -> Result<OperationSnapshot, ServiceError> {
        let manager = self.manager_for(user_id);
        let snapshot = manager.request_cancel(operation_id)?;
        publish_progress(
            &self.events,
            &SubscriberId::from_authorized_host_id(subscriber_id.to_owned()),
            &snapshot,
        );
        Ok(snapshot)
    }

    pub fn cancel_all(&self) {
        let managers = match self.managers.lock() {
            Ok(managers) => managers.values().cloned().collect::<Vec<_>>(),
            Err(poisoned) => poisoned.into_inner().values().cloned().collect::<Vec<_>>(),
        };
        for manager in managers {
            let _ = manager.request_cancel_all();
        }
    }

    fn manager_for(&self, user_id: &str) -> Arc<OperationManager> {
        let mut managers = self
            .managers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        managers
            .entry(user_id.to_owned())
            .or_insert_with(|| Arc::new(OperationManager::default()))
            .clone()
    }
}

struct OwnedOperations {
    manager: Arc<OperationManager>,
    subscriber_id: SubscriberId,
    events: Arc<DaemonEventSink>,
}

impl Operations for OwnedOperations {
    fn start(
        &self,
        kind: OperationKind,
        target: Option<String>,
        message: &str,
    ) -> Result<StartedOperation, ServiceError> {
        let started = self.manager.start(kind, target, "starting", message)?;
        publish_progress(&self.events, &self.subscriber_id, &started.snapshot);
        Ok(started)
    }

    fn progress(&self, operation_id: &str, phase: &str, message: &str) -> Result<(), ServiceError> {
        let snapshot = self.manager.progress(operation_id, phase, message, None)?;
        publish_progress(&self.events, &self.subscriber_id, &snapshot);
        Ok(())
    }

    fn finish(
        &self,
        operation_id: &str,
        state: OperationState,
        phase: &str,
        message: String,
        error: Option<ServiceError>,
        result: Option<serde_json::Value>,
    ) {
        if let Ok(transition) =
            self.manager
                .finish(operation_id, state, phase, message, error, result)
        {
            if transition.committed {
                self.events.publish(
                    EventScope::Owner(self.subscriber_id.clone()),
                    "operation:terminal",
                    serde_json::to_value(transition.snapshot).unwrap_or(serde_json::Value::Null),
                );
            }
        }
    }
}

fn publish_progress(
    events: &DaemonEventSink,
    subscriber_id: &SubscriberId,
    snapshot: &OperationSnapshot,
) {
    events.publish(
        EventScope::Owner(subscriber_id.clone()),
        "operation:progress",
        serde_json::to_value(snapshot).unwrap_or(serde_json::Value::Null),
    );
}

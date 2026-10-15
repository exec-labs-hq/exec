//! At most 128 correlated requests; every departure settles or abandons its owner.
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use exec_domain::reliability::ServiceError;
use serde_json::Value;
use tokio::sync::oneshot::{channel, Receiver, Sender};

use super::conflict::LeaseConflict;

pub(super) enum Reply {
    Response(Result<Value, ServiceError>),
    /// A host `busy` whose bounded recovery context validated; the error is the unchanged canonical one.
    Conflict(ServiceError, LeaseConflict),
    Disconnected(ServiceError),
}
const MAX_PENDING: usize = 128;

#[derive(Default)]
pub(super) struct Pending {
    entries: Mutex<HashMap<u64, Sender<Reply>>>,
}

impl Pending {
    #[cfg(test)]
    pub(super) fn count(&self) -> usize {
        self.entries.lock().unwrap().len()
    }
    pub(super) fn register(
        &self,
        id: u64,
        alive: &AtomicBool,
    ) -> Result<Receiver<Reply>, ServiceError> {
        let mut entries = self.entries.lock().map_err(|_| ServiceError::internal())?;
        // Failure changes alive before draining this same mutex. A request can
        // therefore never enter after the final drain and remain orphaned.
        if !alive.load(Ordering::Acquire) {
            return Err(super::errors::unavailable());
        }
        if entries.len() >= MAX_PENDING || entries.contains_key(&id) {
            return Err(super::errors::busy());
        }
        let (sender, receiver) = channel();
        entries.insert(id, sender);
        Ok(receiver)
    }

    pub(super) fn settle(&self, id: u64, reply: Result<Value, ServiceError>) {
        if let Some(sender) = self
            .entries
            .lock()
            .ok()
            .and_then(|mut entries| entries.remove(&id))
        {
            let _ = sender.send(Reply::Response(reply));
        }
    }

    /// Same remove-and-send body as `settle`: one correlation, one reply, no second map.
    pub(super) fn settle_conflict(&self, id: u64, error: ServiceError, conflict: LeaseConflict) {
        if let Some(sender) = self
            .entries
            .lock()
            .ok()
            .and_then(|mut entries| entries.remove(&id))
        {
            let _ = sender.send(Reply::Conflict(error, conflict));
        }
    }

    pub(super) fn abandon(&self, id: u64) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.remove(&id);
        }
    }

    pub(super) fn fail_all(&self, error: ServiceError) {
        let entries = match self.entries.lock() {
            Ok(mut entries) => std::mem::take(&mut *entries),
            Err(poisoned) => std::mem::take(&mut *poisoned.into_inner()),
        };
        for sender in entries.into_values() {
            let _ = sender.send(Reply::Disconnected(error.clone()));
        }
    }
}

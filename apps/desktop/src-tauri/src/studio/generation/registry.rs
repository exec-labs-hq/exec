//! One registry of real generation work (contracts 13.3): four jobs per verified user,
//! sixteen globally, plus the weighted memory budget. A slot is released only when the
//! LAST owner of the real work drops; a timeout, UI waiter, run end or account teardown
//! never releases capacity for accepted work.

use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use exec_domain::reliability::ServiceError;
use tokio::sync::{Notify, OwnedSemaphorePermit};

use super::memory::MemoryBudget;
use crate::studio::host::errors;
use crate::studio::state::Project;
use crate::studio::video::job::cancel::CancelToken;

pub(crate) const PER_USER: usize = 4;
pub(crate) const TOTAL: usize = 16;

#[derive(Default)]
struct Counts {
    total: usize,
    per_user: HashMap<String, usize>,
    cancels: HashMap<String, (String, CancelToken)>,
}
pub(crate) struct GenerationRegistry {
    counts: Mutex<Counts>,
    pub(crate) memory: MemoryBudget,
    /// Wake-up hint for status waiters. It is never project or generation authority.
    pub(crate) changed: Notify,
    /// The model picker's 10-minute copy (contracts 13.8).
    pub(crate) picker: super::picker::PickerCache,
}

/// Admission for one job. Holds the retained project's `active_generations` count.
pub(crate) struct Slot {
    registry: Arc<GenerationRegistry>,
    user: String,
    project: Arc<Project>,
    generation_id: Mutex<Option<String>>,
}
/// Everything a task, blocking closure or accepted host settlement must retain.
#[derive(Clone)]
pub(crate) struct WorkHold {
    pub(crate) slot: Arc<Slot>,
    memory: Arc<OwnedSemaphorePermit>,
}

impl WorkHold {
    pub(crate) fn new(slot: Arc<Slot>, memory: OwnedSemaphorePermit) -> Self {
        Self {
            slot,
            memory: Arc::new(memory),
        }
    }

    #[cfg(test)]
    pub(crate) fn memory_units(&self) -> usize {
        self.memory.num_permits()
    }
}

impl GenerationRegistry {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            counts: Mutex::new(Counts::default()),
            memory: MemoryBudget::new(),
            changed: Notify::new(),
            picker: super::picker::PickerCache::default(),
        })
    }

    /// `user` is the verified principal's user id, never an actor, run id or caller JSON.
    pub(crate) fn admit(
        self: &Arc<Self>,
        user: &str,
        project: &Arc<Project>,
    ) -> Result<Arc<Slot>, ServiceError> {
        let mut counts = self.counts.lock().map_err(|_| errors::unavailable())?;
        let mine = counts.per_user.get(user).copied().unwrap_or(0);
        if counts.total >= TOTAL || mine >= PER_USER {
            return Err(errors::busy());
        }
        counts.total += 1;
        counts.per_user.insert(user.to_owned(), mine + 1);
        project.active_generations.fetch_add(1, Ordering::AcqRel);
        Ok(Arc::new(Slot {
            registry: self.clone(),
            user: user.to_owned(),
            project: project.clone(),
            generation_id: Mutex::new(None),
        }))
    }

    pub(crate) fn bind_cancel(&self, slot: &Slot, generation_id: &str) -> CancelToken {
        let token = CancelToken::new();
        if let Ok(mut guard) = slot.generation_id.lock() {
            *guard = Some(generation_id.to_owned());
        }
        let mut counts = self.counts.lock().unwrap_or_else(|p| p.into_inner());
        counts.cancels.insert(
            generation_id.to_owned(),
            (slot.project.id.clone(), token.clone()),
        );
        token
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn cancel_job(&self, project_id: &str, generation_id: &str) -> bool {
        let token = self
            .counts
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .cancels
            .get(generation_id)
            .filter(|(pid, _)| pid == project_id)
            .map(|(_, token)| token.clone());
        if let Some(token) = token {
            token.cancel();
            self.notify_changed();
            true
        } else {
            false
        }
    }

    pub(crate) fn notify_changed(&self) {
        self.changed.notify_waiters();
    }

    #[cfg(test)]
    pub(crate) fn live(&self) -> (usize, usize) {
        let counts = self.counts.lock().unwrap_or_else(|p| p.into_inner());
        (counts.total, counts.per_user.values().sum())
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        // Poisoning cannot leave capacity stranded: the guard is recovered.
        let mut counts = self
            .registry
            .counts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        counts.total = counts.total.saturating_sub(1);
        if let Some(mine) = counts.per_user.get_mut(&self.user) {
            *mine = mine.saturating_sub(1);
            if *mine == 0 {
                counts.per_user.remove(&self.user);
            }
        }
        if let Some(id) = self
            .generation_id
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take()
        {
            counts.cancels.remove(&id);
        }
        self.project
            .active_generations
            .fetch_sub(1, Ordering::AcqRel);
        drop(counts);
        self.registry.notify_changed();
    }
}

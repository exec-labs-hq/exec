//! Bounded live acknowledgements survive a failed durable confirmation write.
use std::collections::HashMap;
use std::sync::Mutex;
const CAPACITY: usize = 5;

#[derive(Default)]
pub(super) struct Confirmations(Mutex<HashMap<String, bool>>);

pub(super) enum Reservation<'a> {
    Waiting,
    Confirmed,
    Attempt(Attempt<'a>),
}

pub(super) struct Attempt<'a> {
    cache: &'a Confirmations,
    key: String,
    confirmed: bool,
}

impl Confirmations {
    pub(super) fn begin(&self, key: &str) -> Reservation<'_> {
        let mut rows = self.0.lock().unwrap_or_else(|poison| poison.into_inner());
        if let Some(confirmed) = rows.get(key) {
            return if *confirmed {
                Reservation::Confirmed
            } else {
                Reservation::Waiting
            };
        }
        if rows.len() == CAPACITY {
            return Reservation::Waiting;
        }
        rows.insert(key.into(), false);
        Reservation::Attempt(Attempt {
            cache: self,
            key: key.into(),
            confirmed: false,
        })
    }
    pub(super) fn forget(&self, key: &str) {
        self.0
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .remove(key);
    }
}

impl Attempt<'_> {
    /// Called only after a genuine successful native close, before DB effects.
    pub(super) fn confirm(mut self) {
        self.cache
            .0
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .insert(self.key.clone(), true);
        self.confirmed = true;
    }
}

impl Drop for Attempt<'_> {
    fn drop(&mut self) {
        if !self.confirmed {
            self.cache.forget(&self.key);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_io_releases_a_slot_and_concurrent_calls_wait() {
        let cache = Confirmations::default();
        let Reservation::Attempt(attempt) = cache.begin("pending") else {
            panic!("first call reserves");
        };
        assert!(matches!(cache.begin("pending"), Reservation::Waiting));
        drop(attempt);
        assert!(matches!(cache.begin("pending"), Reservation::Attempt(_)));
    }

    #[test]
    fn bounded_confirmations_block_new_io_until_finalization_frees_a_slot() {
        let cache = Confirmations::default();
        for id in 0..CAPACITY {
            let Reservation::Attempt(attempt) = cache.begin(&id.to_string()) else {
                panic!("available slot");
            };
            attempt.confirm();
        }
        assert!(matches!(cache.begin("0"), Reservation::Confirmed));
        assert!(matches!(cache.begin("later"), Reservation::Waiting));
        assert_eq!(cache.0.lock().unwrap().len(), CAPACITY);
        cache.forget("0");
        assert!(matches!(cache.begin("later"), Reservation::Attempt(_)));
    }
}

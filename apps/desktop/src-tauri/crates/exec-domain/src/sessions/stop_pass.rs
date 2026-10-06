//! A bounded, fair stop pass; uncertainty stays pending until verified cleanup.
use super::*;
impl SessionService {
    /// Close the sessions of stopped starts, once their starter has left.
    pub fn run_stops(&self) -> bool {
        self.run_stops_checked().unwrap_or(false)
    }

    /// One bounded pass; incomplete cleanup remains durable and is an unhealthy pass.
    pub fn run_stops_checked(&self) -> Result<bool, String> {
        let pending = {
            let mut cursor = self
                .stop_cursor
                .lock()
                .map_err(|_| "Saved stop progress is unavailable.".to_string())?;
            let rows = self
                .store
                .starts_needing_close_page(cursor.as_ref(), CLOSES_PER_PASS)?;
            *cursor = if rows.len() < CLOSES_PER_PASS as usize {
                None
            } else {
                rows.last().and_then(|row| {
                    row.stop_requested_at_ms
                        .map(|at| (at, row.idempotency_key.clone()))
                })
            };
            rows
        };
        let mut worked = false;
        let mut failure = None;
        for request in pending {
            self.registry.cancel(&request.idempotency_key);
            // A spawn that finishes late must not escape: wait for the starter.
            if !self
                .registry
                .wait_until_gone(&request.idempotency_key, self.stop_wait)
            {
                continue;
            }
            if self
                .effects
                .close_conversation(&request.user_id, &request.conversation_id)
                .is_err()
            {
                failure.get_or_insert_with(|| "Exec could not close saved agent work.".to_string());
                continue;
            }
            let now = self.effects.now_ms();
            if let Err(error) = self
                .store
                .revoke_conversation_capability(&request.conversation_id, now)
            {
                failure.get_or_insert(error);
                continue;
            }
            match self.store.mark_start_closed(&request.idempotency_key, now) {
                Ok(()) => worked = true,
                Err(error) => {
                    failure.get_or_insert(error);
                }
            }
        }
        failure.map_or(Ok(worked), Err)
    }
}

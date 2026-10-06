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
            let permit = match self.close_confirmations.begin(&request.idempotency_key) {
                close_confirmation::Reservation::Waiting => {
                    failure.get_or_insert_with(|| {
                        "Exec is still saving agent stop confirmations.".into()
                    });
                    continue;
                }
                close_confirmation::Reservation::Confirmed => None,
                close_confirmation::Reservation::Attempt(permit) => Some(permit),
            };
            if let Some(permit) = permit {
                let reserved = match self.store.reserve_loop_close(
                    &request.user_id,
                    &request.idempotency_key,
                    &self.close_epoch,
                    self.effects.now_ms(),
                ) {
                    Ok(reserved) => reserved,
                    Err(error) => {
                        failure.get_or_insert(error);
                        continue;
                    }
                };
                if matches!(reserved, crate::store::loops::CloseAttempt::Exhausted) {
                    if let Err(error) = self.store.record_loop_close_failure(
                        &request.user_id,
                        &request.idempotency_key,
                        &self.close_epoch,
                        self.effects.now_ms(),
                    ) {
                        failure.get_or_insert(error);
                    }
                    failure.get_or_insert_with(|| {
                        "Exec could not close saved agent work.".to_string()
                    });
                    continue;
                }
                if !matches!(reserved, crate::store::loops::CloseAttempt::Confirmed) {
                    if self
                        .effects
                        .close_conversation(&request.user_id, &request.conversation_id)
                        .is_err()
                    {
                        if let Err(error) = self.store.record_loop_close_failure(
                            &request.user_id,
                            &request.idempotency_key,
                            &self.close_epoch,
                            self.effects.now_ms(),
                        ) {
                            failure.get_or_insert(error);
                        }
                        failure.get_or_insert_with(|| {
                            "Exec could not close saved agent work.".to_string()
                        });
                        continue;
                    }
                    permit.confirm();
                }
            }
            if let Err(error) = self.store.confirm_loop_close(
                &request.user_id,
                &request.idempotency_key,
                &self.close_epoch,
            ) {
                failure.get_or_insert(error);
                continue;
            }
            let now = self.effects.now_ms();
            let binding = self
                .store
                .pending_owned_conversation_stop(&request.user_id, &request.conversation_id)
                .and_then(|pending| {
                    if pending {
                        self.store.complete_owned_conversation_stop(
                            &request.user_id,
                            &request.conversation_id,
                            now / 1000,
                        )
                    } else {
                        // A cancelled pre-spawn start has no conversation binding.
                        Ok(())
                    }
                });
            if let Err(error) = binding {
                failure.get_or_insert(error);
                continue;
            }
            if let Err(error) = self
                .store
                .revoke_conversation_capability(&request.conversation_id, now)
            {
                failure.get_or_insert(error);
                continue;
            }
            match self.store.mark_start_closed(&request.idempotency_key, now) {
                Ok(()) => {
                    worked = true;
                    self.close_confirmations.forget(&request.idempotency_key);
                }
                Err(error) => {
                    failure.get_or_insert(error);
                }
            }
        }
        failure.map_or(Ok(worked), Err)
    }
}

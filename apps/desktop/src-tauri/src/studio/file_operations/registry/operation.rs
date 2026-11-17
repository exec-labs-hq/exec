use super::*;

impl Operation {
    pub(crate) fn retain_work(self: &Arc<Self>) -> Result<WorkOwner, ServiceError> {
        let state = self.state.lock().map_err(|_| errors::unavailable())?;
        if self.cancelled.load(Ordering::Acquire)
            || !self.work_owned.load(Ordering::Acquire)
            || state.at.elapsed() > TTL
            || !matches!(state.status, Status::Pending)
        {
            return Err(not_found());
        }
        self.retained_work
            .try_update(Ordering::AcqRel, Ordering::Acquire, |count| {
                count.checked_add(1)
            })
            .map_err(|_| errors::busy())?;
        Ok(WorkOwner {
            operation: self.clone(),
        })
    }

    pub(crate) fn check(&self) -> Result<(), ServiceError> {
        if self.cancelled.load(Ordering::Acquire) {
            return Err(not_found());
        }
        let state = self.state.lock().map_err(|_| errors::unavailable())?;
        if state.at.elapsed() > TTL || !matches!(state.status, Status::Pending) {
            return Err(not_found());
        }
        Ok(())
    }

    pub(crate) fn status(&self) -> Result<Status, ServiceError> {
        self.state
            .lock()
            .map(|state| state.status.clone())
            .map_err(|_| errors::unavailable())
    }

    pub(crate) fn selection_received(&self) {
        self.dialog.store(false, Ordering::Release);
    }

    pub(crate) fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
        self.cancellation.notify_waiters();
        self.publish(Status::Cancelled);
    }

    pub(crate) async fn cancelled(&self) {
        loop {
            let notified = self.cancellation.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.cancelled.load(Ordering::Acquire) {
                return;
            }
            notified.await;
        }
    }

    pub(crate) fn fail(&self, error: ServiceError) {
        self.publish(Status::Failed {
            error: error.into(),
        });
    }

    pub(crate) fn finish(&self, result: Result<Value, ServiceError>) {
        self.finish_with_details(result.map_err(|error| (error, None)));
    }

    pub(crate) fn finish_with_details(&self, result: Result<Value, (ServiceError, Option<Value>)>) {
        if !self.cancelled.load(Ordering::Acquire) {
            self.publish(match result {
                Ok(result) => Status::Completed { result },
                Err((error, details)) => Status::Failed {
                    error: Failure::with_details(error, details),
                },
            });
        }
        self.work_owned.store(false, Ordering::Release);
    }

    pub(crate) fn release_cleanup_owner(&self) {
        self.work_owned.store(false, Ordering::Release);
    }

    pub(super) fn publish(&self, status: Status) {
        let changed = if let Ok(mut state) = self.state.lock() {
            if matches!(state.status, Status::Pending) {
                state.status = status.clone();
                state.at = Instant::now();
                true
            } else {
                false
            }
        } else {
            false
        };
        if changed {
            (self.events)(self, status);
        }
    }

    pub(super) fn owns_capacity(&self) -> bool {
        self.work_owned.load(Ordering::Acquire)
            || self.retained_work.load(Ordering::Acquire) > 0
            || self.dialog.load(Ordering::Acquire)
    }
}

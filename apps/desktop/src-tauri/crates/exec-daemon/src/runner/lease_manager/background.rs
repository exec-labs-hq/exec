//! Wait for renewal, lease expiry, or a newly adopted enrollment.

use super::*;

impl RunnerLeaseManager {
    pub fn spawn_background(self: &Arc<Self>, handle: &tokio::runtime::Handle) {
        let weak = Arc::downgrade(self);
        let wake = self.wake.clone();
        handle.spawn(async move {
            let mut backoff = 2u64;
            loop {
                let Some(manager) = weak.upgrade() else {
                    return;
                };
                let now = chrono::Utc::now().timestamp_millis();
                backoff = match manager.tick_once(now).await {
                    Ok(()) | Err(RenewError::Revoked) => 2,
                    Err(RenewError::Transient) => (backoff * 2).min(15),
                };
                let deadline = manager
                    .state
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .record
                    .as_ref()
                    .filter(|record| !record.revoked)
                    .map(|record| record.lease_expires_at_ms);
                drop(manager);
                let Some(deadline) = deadline else {
                    wake.notified().await;
                    continue;
                };
                let mut delay = Duration::from_secs(backoff);
                let remaining = deadline.saturating_sub(chrono::Utc::now().timestamp_millis());
                if remaining > 0 {
                    delay = delay.min(Duration::from_millis(remaining as u64));
                }
                tokio::select! {
                    () = wake.notified() => {},
                    () = tokio::time::sleep(delay) => {},
                }
            }
        });
    }
}

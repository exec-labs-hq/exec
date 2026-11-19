use super::*;

impl HostBridge {
    pub(super) fn monitor(self: &Arc<Self>) {
        if self.monitored.swap(true, Ordering::AcqRel) {
            return;
        }
        let weak = Arc::downgrade(self);
        tauri::async_runtime::spawn(async move {
            let mut ticks = 0_u8;
            let mut misses = 0_u8;
            let mut last_generation = 0;
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                let Some(host) = weak.upgrade() else {
                    return;
                };
                if host.closed.load(Ordering::Acquire) {
                    return;
                }
                if !host.desired.load(Ordering::Acquire) {
                    continue;
                }
                ticks = (ticks + 1) % 10;
                match host.live() {
                    Some(connection) => {
                        if connection.generation != last_generation {
                            last_generation = connection.generation;
                            misses = 0;
                        }
                        if ticks == 0 {
                            misses = if connection.ping() {
                                0
                            } else {
                                misses.saturating_add(1)
                            };
                            if misses >= 3 {
                                connection.fail(errors::unavailable());
                            }
                        }
                        host.maybe_retire_idle();
                        let stable = host.current.lock().ok().is_some_and(|current| {
                            current.as_ref().is_some_and(|(_, since)| {
                                since.elapsed() >= Duration::from_secs(30)
                            })
                        });
                        if stable {
                            if let Ok(mut retry) = host.retry.lock() {
                                retry.failures = 0;
                            }
                        }
                    }
                    None => {
                        if host.retry.lock().map_or(true, |retry| retry.failures >= 5) {
                            continue;
                        }
                        let _ = host
                            .ensure(host.epoch.load(Ordering::Acquire), Deadline::command())
                            .await;
                    }
                }
            }
        });
    }
}

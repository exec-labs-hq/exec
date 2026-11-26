//! Per-epoch storage-health, artifact-recovery and idle-session supervisors.

use super::*;

impl HarnessHostRuntime {
    pub(crate) fn start_health_supervisor(&self, user_id: String, bridge: Arc<HarnessHostBridge>) {
        let supervisors = self.health_supervisor_generation.clone();
        let generation = supervisors.fetch_add(1, Ordering::AcqRel) + 1;
        let health = self.commit_health.clone();
        let health_bridge = bridge.clone();
        let artifact_supervisors = supervisors.clone();
        let artifact_store = self.store.clone();
        let artifacts = self.artifacts.clone();
        let artifact_recovery_gate = self.artifact_recovery_gate.clone();
        let storage_events = self.events.clone();
        let artifact_events = self.events.clone();
        tokio::spawn(async move {
            let mut published = StorageHealth::Healthy;
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                if supervisors.load(Ordering::Acquire) != generation {
                    return;
                }
                let current = health.health();
                if current == published {
                    continue;
                }
                emit_storage_health(storage_events.as_ref(), current);
                if current == StorageHealth::Stalled {
                    health_bridge.interrupt_active_sessions().await;
                }
                published = current;
            }
        });
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                if artifact_supervisors.load(Ordering::Acquire) != generation {
                    return;
                }
                let store = artifact_store.clone();
                let artifacts = artifacts.clone();
                let recovery_gate = artifact_recovery_gate.clone();
                let events = artifact_events.clone();
                let result = tokio::task::spawn_blocking(move || {
                    let _guard = recovery_gate
                        .lock()
                        .map_err(|_| "local output recovery lock is unavailable".to_string())?;
                    artifacts.recover_interrupted(&store, true, chrono::Utc::now().timestamp())
                })
                .await;
                match result {
                    Ok(Ok(recovered)) => {
                        for conversation_id in recovered {
                            crate::event_sink::emit(
                                events.as_ref(),
                                EventScope::Everyone,
                                HARNESS_RESYNCHRONISE,
                                conversation_id,
                            );
                        }
                    }
                    Ok(Err(_)) | Err(_) => {
                        tracing::info!(target: "harness-host", "local output recovery is waiting for storage");
                    }
                }
            }
        });
        self.start_idle_reaper(user_id, bridge, generation);
    }
}

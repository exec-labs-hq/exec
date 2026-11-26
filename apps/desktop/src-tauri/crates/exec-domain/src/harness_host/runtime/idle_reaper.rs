//! Bounded passive retirement for idle sessions in the current Host epoch.

use super::*;

const MAX_IDLE_REAPER_BATCH: i64 = 16;

fn select_idle_sessions(
    current_session_ids: &[String],
    durable_candidates: Vec<String>,
    is_active_turn: impl Fn(&str) -> bool,
    has_background_liveness: impl Fn(&str) -> bool,
) -> Vec<String> {
    durable_candidates
        .into_iter()
        .filter(|session_id| {
            current_session_ids
                .iter()
                .any(|current| current == session_id)
        })
        .filter(|session_id| !is_active_turn(session_id))
        .filter(|session_id| !has_background_liveness(session_id))
        .collect()
}

impl HarnessHostRuntime {
    /// Start one epoch-scoped passive reaper. It never infers activity from
    /// renderer state: the ledger pre-filter, active-turn map, and committed
    /// task liveness are all native ownership facts.
    pub(crate) fn start_idle_reaper(
        &self,
        user_id: String,
        bridge: Arc<HarnessHostBridge>,
        generation: u64,
    ) {
        let supervisors = self.health_supervisor_generation.clone();
        let store = self.store.clone();
        let background_liveness = self.background_liveness.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(deadlines::HARNESS_SESSION_IDLE_REAPER_TICK);
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            // `interval` ticks immediately. Consume that tick so a just-bound
            // session must remain quiet for at least one full poll interval.
            interval.tick().await;
            loop {
                interval.tick().await;
                if supervisors.load(Ordering::Acquire) != generation {
                    return;
                }
                let lookup_store = store.clone();
                let lookup_user_id = user_id.clone();
                let idle_before = chrono::Utc::now().timestamp()
                    - deadlines::HARNESS_SESSION_IDLE_REAPER_WINDOW.as_secs() as i64;
                let candidates = match tokio::task::spawn_blocking(move || {
                    lookup_store.idle_harness_session_ids(
                        &lookup_user_id,
                        idle_before,
                        MAX_IDLE_REAPER_BATCH,
                    )
                })
                .await
                {
                    Ok(Ok(candidates)) => candidates,
                    Ok(Err(_error)) => {
                        tracing::warn!(target: "harness-host", "idle session sweep skipped");
                        continue;
                    }
                    Err(_) => {
                        tracing::info!(target: "harness-host", "idle session sweep worker stopped");
                        continue;
                    }
                };
                let current = bridge.current_session_ids();
                let sessions = select_idle_sessions(
                    &current,
                    candidates,
                    |session_id| bridge.has_active_turn(session_id),
                    |session_id| background_liveness.contains(&user_id, session_id),
                );
                let mut closes = tokio::task::JoinSet::new();
                for session_id in sessions {
                    let request_bridge = bridge.clone();
                    let close_liveness = background_liveness.clone();
                    let close_user_id = user_id.clone();
                    closes.spawn(async move {
                        // A user turn or child task may have begun after the
                        // sweep filter ran. Re-check at the last safe point
                        // before adding a priority close request to the pipe.
                        if request_bridge.has_active_turn(&session_id)
                            || close_liveness.contains(&close_user_id, &session_id)
                        {
                            return (session_id, request_bridge, None);
                        }
                        let response = tokio::time::timeout(
                            deadlines::HARNESS_BRIDGE_REQUEST_BOUND,
                            request_bridge.request(HarnessRequest::SessionCloseRequest(
                                SessionCloseRequest {
                                    op: "session.close".into(),
                                    session_id: session_id.clone(),
                                },
                            )),
                        )
                        .await;
                        (session_id, request_bridge, Some(response))
                    });
                }
                while let Some(result) = closes.join_next().await {
                    let Ok((session_id, request_bridge, response)) = result else {
                        tracing::info!(target: "harness-host", "idle session close worker stopped");
                        continue;
                    };
                    if matches!(
                        response,
                        Some(Ok(Ok(HarnessResponse::AcknowledgedResult(_))))
                    ) {
                        request_bridge.forget_session(&session_id);
                    } else if response.is_some() {
                        tracing::warn!(target: "harness-host", "idle session close did not complete");
                    }
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_current_epoch_sessions_without_work_are_reapable() {
        let current = vec!["idle".into(), "active".into(), "child-live".into()];
        let selected = select_idle_sessions(
            &current,
            vec![
                "old-epoch".into(),
                "idle".into(),
                "active".into(),
                "child-live".into(),
            ],
            |session_id| session_id == "active",
            |session_id| session_id == "child-live",
        );

        assert_eq!(selected, ["idle"]);
    }
}

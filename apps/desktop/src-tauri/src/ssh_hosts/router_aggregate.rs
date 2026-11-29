//! Aggregate `load_workspace` and `loop_list` reads with account-scoped offline cache retention.

use std::sync::Arc;
use std::thread;

use exec_daemon::client::DaemonClient;
use exec_domain::reliability::ServiceError;
use serde_json::Value;

use super::qualify::qualify_outbound_value;
use super::router::SshHostRouter;
use super::router_aggregate_reads::AggregateQuery;
use super::router_cache::{merge_loop_values, merge_workspace_values};
use super::router_session::ConnectionStamp;
use super::types::SshHostState;
use super::AGGREGATE_HOST_DEADLINE_MS;

impl SshHostRouter {
    pub(super) fn aggregate_load_workspace(
        self: &Arc<Self>,
        payload: Value,
    ) -> Result<Value, ServiceError> {
        let include_archived = payload
            .get("include_archived")
            .or_else(|| payload.get("includeArchived"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let account = self.require_signed_in().ok();
        let local_val = self.local.unary("load_workspace".into(), payload)?;
        let Some((user_id, _, auth_epoch)) = account else {
            return Ok(local_val);
        };
        let (_, hosts) = self.commit_for_account(&user_id, auth_epoch, || {
            self.catalog.list_for_user(&user_id)
        })?;

        let mut fresh =
            self.fetch_aggregate_remote(&user_id, auth_epoch, &hosts, AggregateQuery::Workspace);
        self.commit_for_account(&user_id, auth_epoch, || {
            let (_, hosts) = self.catalog.list_for_user(&user_id)?;
            let slices = hosts
                .iter()
                .filter_map(|host| {
                    self.aggregate_host_slice(
                        &user_id,
                        &host.id,
                        auth_epoch,
                        fresh.remove(&host.id),
                        || self.cache.get_workspace(&user_id, &host.id, auth_epoch),
                    )
                })
                .collect();
            Ok(merge_workspace_values(local_val, slices, include_archived))
        })
    }

    pub(super) fn aggregate_loop_list(
        self: &Arc<Self>,
        payload: Value,
    ) -> Result<Value, ServiceError> {
        let account = self.require_signed_in().ok();
        let local_val = self.local.unary("loop_list".into(), payload)?;
        let Some((user_id, _, auth_epoch)) = account else {
            return Ok(local_val);
        };
        let (_, hosts) = self.commit_for_account(&user_id, auth_epoch, || {
            self.catalog.list_for_user(&user_id)
        })?;

        let mut fresh =
            self.fetch_aggregate_remote(&user_id, auth_epoch, &hosts, AggregateQuery::Loops);
        self.commit_for_account(&user_id, auth_epoch, || {
            let (_, hosts) = self.catalog.list_for_user(&user_id)?;
            let slices = hosts
                .iter()
                .filter_map(|host| {
                    self.aggregate_host_slice(
                        &user_id,
                        &host.id,
                        auth_epoch,
                        fresh
                            .remove(&host.id)
                            .and_then(|(stamp, value)| match value {
                                Value::Array(loops) => Some((stamp, loops)),
                                _ => None,
                            }),
                        || self.cache.get_loops(&user_id, &host.id, auth_epoch),
                    )
                })
                .collect();
            Ok(merge_loop_values(local_val, slices))
        })
    }

    fn aggregate_host_slice<T>(
        &self,
        user_id: &str,
        host_id: &str,
        auth_epoch: u64,
        fresh: Option<(ConnectionStamp, T)>,
        cached: impl FnOnce() -> Option<T>,
    ) -> Option<T> {
        match self.live_slot_for(user_id, host_id, auth_epoch) {
            Some((SshHostState::RunnerRevoked, _, _)) => None,
            Some((SshHostState::Connected, _, current)) => fresh
                .filter(|(stamp, _)| *stamp == current)
                .map(|(_, value)| value)
                .or_else(cached),
            _ => cached(),
        }
    }

    pub(super) fn warm_host_caches_in_background(
        self: &Arc<Self>,
        stamp: ConnectionStamp,
        client: Arc<DaemonClient>,
    ) {
        let router = self.clone();
        thread::spawn(move || {
            if let Ok(ws) = client.call(
                "load_workspace",
                serde_json::json!({ "include_archived": true }),
                "ssh-warm-ws",
                AGGREGATE_HOST_DEADLINE_MS,
            ) {
                let qualified = qualify_outbound_value(&stamp.host_id, None, &ws);
                if router
                    .with_connected(&stamp, || {
                        router.cache.put_workspace(&stamp, qualified);
                        Ok(())
                    })
                    .is_err()
                {
                    return;
                }
            }
            if let Ok(loops) = client.call(
                "loop_list",
                serde_json::json!({}),
                "ssh-warm-loops",
                AGGREGATE_HOST_DEADLINE_MS,
            ) {
                if let Some(arr) = qualify_outbound_value(&stamp.host_id, None, &loops).as_array() {
                    let _ = router.with_connected(&stamp, || {
                        router.cache.put_loops(&stamp, arr.clone());
                        Ok(())
                    });
                }
            }
        });
    }

    pub(super) fn live_slot_for(
        &self,
        user_id: &str,
        host_id: &str,
        auth_epoch: u64,
    ) -> Option<(SshHostState, Option<Arc<DaemonClient>>, ConnectionStamp)> {
        let slots = self.slots.lock().ok()?;
        let slot = slots
            .get(host_id)
            .filter(|slot| slot.stamp.user_id == user_id && slot.stamp.auth_epoch == auth_epoch)?;
        Some((slot.state, slot.client.clone(), slot.stamp.clone()))
    }
}

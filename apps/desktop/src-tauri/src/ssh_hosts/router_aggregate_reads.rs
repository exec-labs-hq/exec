//! Bound foreground SSH reads concurrently across hosts and across desktop requests.

use std::collections::{BTreeSet, HashMap};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

use exec_daemon::client::{DaemonClient, DaemonClientError};
use serde_json::{json, Value};

use super::catalog::StoredSshHost;
use super::qualify::qualify_outbound_value;
use super::router::SshHostRouter;
use super::router_session::ConnectionStamp;
use super::types::SshHostState;

pub(super) const MAX_CONCURRENT_AGGREGATE_READS: usize = 8;
const HOST_BUDGET: Duration = Duration::from_millis(750);
const OVERALL_BUDGET: Duration = Duration::from_secs(1);

#[derive(Clone, Copy, Debug)]
pub(super) enum AggregateQuery {
    Workspace,
    Loops,
}

type FreshHostSlices = HashMap<String, (ConnectionStamp, Value)>;

enum ReadOutcome {
    Fresh(Value),
    Deadline,
    RemoteError,
    Retired,
}

impl AggregateQuery {
    fn request(self) -> (&'static str, Value, &'static str) {
        match self {
            Self::Workspace => (
                "load_workspace",
                json!({ "include_archived": true }),
                "ssh-agg-ws",
            ),
            Self::Loops => ("loop_list", json!({}), "ssh-agg-loops"),
        }
    }

    fn cache(self, router: &SshHostRouter, stamp: &ConnectionStamp, value: &Value) -> bool {
        match (self, value) {
            (Self::Workspace, Value::Object(_)) => {
                router.cache.put_workspace(stamp, value.clone());
                true
            }
            (Self::Loops, Value::Array(loops)) => {
                router.cache.put_loops(stamp, loops.clone());
                true
            }
            _ => false,
        }
    }
}

impl SshHostRouter {
    pub(super) fn fetch_aggregate_remote(
        self: &Arc<Self>,
        user_id: &str,
        auth_epoch: u64,
        hosts: &[StoredSshHost],
        query: AggregateQuery,
    ) -> FreshHostSlices {
        let started_at = Instant::now();
        let deadline = started_at + OVERALL_BUDGET;
        let mut candidates = hosts
            .iter()
            .filter_map(
                |host| match self.live_slot_for(user_id, &host.id, auth_epoch)? {
                    (SshHostState::Connected, Some(client), stamp) => Some((client, stamp)),
                    _ => None,
                },
            )
            .peekable();
        let (completed, results) = mpsc::channel();
        let mut in_flight = 0;
        let mut fresh = HashMap::new();
        let mut fallbacks = BTreeSet::new();

        loop {
            while in_flight < MAX_CONCURRENT_AGGREGATE_READS
                && candidates.peek().is_some()
                && Instant::now() < deadline
            {
                let Ok(permit) = self.aggregate_reads.clone().try_acquire_owned() else {
                    break;
                };
                let Some((client, stamp)) = candidates.next() else {
                    break;
                };
                let router = self.clone();
                let completed = completed.clone();
                let worker = thread::Builder::new()
                    .name("ssh-aggregate-read".into())
                    .spawn(move || {
                        let result = router.read_aggregate_host(&stamp, &client, query, deadline);
                        drop(permit);
                        let _ = completed.send((stamp, result));
                    });
                if worker.is_ok() {
                    in_flight += 1;
                } else {
                    fallbacks.insert("capacity");
                }
            }

            if in_flight == 0 {
                if candidates.peek().is_some() {
                    fallbacks.insert(if Instant::now() >= deadline {
                        "deadline"
                    } else {
                        "capacity"
                    });
                }
                break;
            }
            let wait = deadline.saturating_duration_since(Instant::now());
            let Ok((stamp, result)) = results.recv_timeout(wait) else {
                fallbacks.insert("deadline");
                break;
            };
            in_flight -= 1;
            match result {
                ReadOutcome::Fresh(value) => {
                    fresh.insert(stamp.host_id.clone(), (stamp, value));
                }
                ReadOutcome::Deadline => {
                    fallbacks.insert("deadline");
                }
                ReadOutcome::RemoteError => {
                    fallbacks.insert("remote_error");
                }
                ReadOutcome::Retired => {}
            }
        }

        let elapsed = started_at.elapsed();
        exec_runtime_metrics::observe(
            exec_runtime_metrics::SSH_AGGREGATE_DURATION_SECONDS,
            elapsed.as_secs_f64(),
            &[],
        );
        for reason in &fallbacks {
            exec_runtime_metrics::inc(
                exec_runtime_metrics::SSH_AGGREGATE_FALLBACKS_TOTAL,
                &[("reason", reason)],
            );
        }
        if !fallbacks.is_empty() {
            tracing::warn!(
                target: "ssh-hosts",
                query = ?query,
                available_hosts = fresh.len(),
                reasons = ?fallbacks,
                elapsed_ms = elapsed.as_millis(),
                "SSH host aggregate used available results"
            );
        }
        fresh
    }

    fn read_aggregate_host(
        self: &Arc<Self>,
        stamp: &ConnectionStamp,
        client: &DaemonClient,
        query: AggregateQuery,
        deadline: Instant,
    ) -> ReadOutcome {
        if self.with_connected(stamp, || Ok(())).is_err() {
            return ReadOutcome::Retired;
        }
        let budget_ms = deadline
            .saturating_duration_since(Instant::now())
            .min(HOST_BUDGET)
            .as_millis() as i64;
        if budget_ms == 0 {
            return ReadOutcome::Deadline;
        }
        let (operation, payload, key) = query.request();
        match client.call(operation, payload, key, budget_ms) {
            Ok(raw) => {
                let value = qualify_outbound_value(&stamp.host_id, None, &raw);
                match self.with_connected(stamp, || Ok(query.cache(self, stamp, &value))) {
                    Ok(true) => ReadOutcome::Fresh(value),
                    Ok(false) => ReadOutcome::RemoteError,
                    Err(_) => ReadOutcome::Retired,
                }
            }
            Err(DaemonClientError::Timeout) => ReadOutcome::Deadline,
            Err(DaemonClientError::Transport(_)) => {
                self.handle_unexpected_disconnect(stamp);
                ReadOutcome::RemoteError
            }
            Err(DaemonClientError::Operation(_)) => ReadOutcome::RemoteError,
        }
    }
}

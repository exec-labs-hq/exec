//! Fenced remote event delivery and connection retirement.

use std::sync::Arc;
use std::thread;

use exec_daemon::client::{DaemonClient, DaemonEvent};
use serde_json::Value;
use tauri::Emitter;

use super::bootstrap::spawn_bounded_reconnect;
use super::router::SshHostRouter;
use super::router_cache::transform_remote_event;
use super::router_session::{stale_connection, ConnectionStamp};
use super::types::SshHostState;

impl SshHostRouter {
    pub(super) fn spawn_event_pump(
        self: &Arc<Self>,
        stamp: ConnectionStamp,
        client: Arc<DaemonClient>,
    ) {
        let Some(events) = client.take_events() else {
            return;
        };
        let router = self.clone();
        thread::spawn(move || {
            while let Ok(event) = events.recv() {
                if !router.deliver_remote_event(&stamp, event, |name, payload| {
                    if let Some(app) = &router.app {
                        let _ = app.emit(&name, payload);
                    }
                }) {
                    break;
                }
            }
            router.handle_unexpected_disconnect(&stamp);
        });
    }

    pub(super) fn deliver_remote_event(
        &self,
        stamp: &ConnectionStamp,
        event: DaemonEvent,
        emit: impl FnOnce(String, Value),
    ) -> bool {
        let raw_pty = ["pty-data-", "pty-exit-", "pty-sync-"]
            .iter()
            .find_map(|prefix| event.name.strip_prefix(*prefix))
            .map(str::to_owned);
        let is_exit = event.name.starts_with("pty-exit-");
        self.with_connected(stamp, || {
            let is_client_pty = raw_pty
                .as_deref()
                .is_some_and(|pty_id| self.is_tracked_pty(stamp, pty_id));
            if let Some(pty_id) = raw_pty.as_deref().filter(|_| is_exit && is_client_pty) {
                self.untrack_client_pty(stamp, pty_id);
            }
            let (name, payload) = transform_remote_event(&stamp.host_id, event, is_client_pty);
            emit(name, payload);
            Ok(())
        })
        .is_ok()
    }

    pub(super) fn handle_unexpected_disconnect(self: &Arc<Self>, stamp: &ConnectionStamp) {
        let Ok((attempt, retired)) = self.with_slot(stamp, |slot| {
            if slot.state != SshHostState::Connected {
                return Err(stale_connection());
            }
            slot.stamp.generation = self.next_connection_generation()?;
            slot.state = SshHostState::Reconnecting;
            slot.status_message = Some("Reconnecting...".into());
            self.emit_hosts_changed(Some(&stamp.host_id));
            Ok((slot.stamp.clone(), slot.client.take()))
        }) else {
            return;
        };
        if let Some(client) = retired {
            client.close();
        }
        if self.app.is_some() {
            spawn_bounded_reconnect(self.clone(), attempt);
        }
    }
}

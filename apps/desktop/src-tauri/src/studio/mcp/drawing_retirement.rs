//! Ordinary drawing history expires with its server-derived MCP actor.
use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde_json::json;
use tokio::sync::mpsc;

use super::identity::host_actor;
use crate::studio::{
    host::{errors, Connection},
    state::StudioState,
};

pub(in crate::studio) struct Retirement {
    actor: String,
    host: Arc<Connection>,
}

type Reservation = mpsc::OwnedPermit<Retirement>;

#[derive(Default)]
pub(super) struct Actors(Mutex<Registry>);

#[derive(Default)]
struct Registry {
    closed: bool,
    sessions: HashMap<String, Entry>,
}

struct Entry {
    in_flight: usize,
    ended: bool,
    reservation: Reservation,
}

impl Actors {
    pub(super) fn admit(
        self: &Arc<Self>,
        state: &Arc<StudioState>,
        session: &str,
        live: impl FnOnce() -> bool,
    ) -> Result<Activity, ServiceError> {
        self.begin(session, &state.drawing_retirements, live)?;
        Ok(Activity {
            actors: self.clone(),
            state: state.clone(),
            session: session.to_owned(),
        })
    }

    fn begin(
        &self,
        session: &str,
        queue: &mpsc::Sender<Retirement>,
        live: impl FnOnce() -> bool,
    ) -> Result<(), ServiceError> {
        let mut registry = self.0.lock().map_err(|_| errors::unavailable())?;
        // Session revocation invalidates the local MCP permit before it marks this entry ended.
        if registry.closed
            || !live()
            || registry
                .sessions
                .get(session)
                .is_some_and(|entry| entry.ended)
        {
            return Err(ServiceError::new(
                "not_allowed",
                "This session's access is not valid.",
                false,
            ));
        }
        use std::collections::hash_map::Entry as Slot;
        let entry = match registry.sessions.entry(session.to_owned()) {
            Slot::Occupied(slot) => slot.into_mut(),
            Slot::Vacant(slot) => {
                // One slot for each possible history owner until its retirement is published.
                // Burst disconnects can never exhaust the queue halfway through cleanup.
                let reservation = queue
                    .clone()
                    .try_reserve_owned()
                    .map_err(|_| errors::busy())?;
                slot.insert(Entry {
                    in_flight: 0,
                    ended: false,
                    reservation,
                })
            }
        };
        entry.in_flight += 1;
        Ok(())
    }

    /// Runs on the socket reader. No filesystem access, process startup or wait.
    pub(super) fn end(&self, state: &StudioState, session: &str) {
        if let Some(reservation) = self.end_session(session) {
            enqueue(state, session, reservation);
        }
    }

    fn end_session(&self, session: &str) -> Option<Reservation> {
        let mut registry = self.0.lock().ok()?;
        registry.sessions.get_mut(session)?.ended = true;
        take_ready(&mut registry, session)
    }

    pub(super) fn close(&self, state: &StudioState) {
        let ready = {
            let Ok(mut registry) = self.0.lock() else {
                return;
            };
            registry.closed = true;
            registry
                .sessions
                .values_mut()
                .for_each(|entry| entry.ended = true);
            let ready = registry
                .sessions
                .iter()
                .filter(|(_, entry)| entry.in_flight == 0)
                .map(|(session, _)| session.clone())
                .collect::<Vec<_>>();
            ready
                .into_iter()
                .filter_map(|session| {
                    take_ready(&mut registry, &session).map(|reservation| (session, reservation))
                })
                .collect::<Vec<_>>()
        };
        for (session, reservation) in ready {
            enqueue(state, &session, reservation);
        }
    }

    fn finish(&self, session: &str) -> Option<Reservation> {
        let mut registry = self.0.lock().ok()?;
        registry.sessions.get_mut(session)?.in_flight -= 1;
        take_ready(&mut registry, session)
    }
}

fn take_ready(registry: &mut Registry, session: &str) -> Option<Reservation> {
    if !registry
        .sessions
        .get(session)
        .is_some_and(|entry| entry.ended && entry.in_flight == 0)
    {
        return None;
    }
    registry
        .sessions
        .remove(session)
        .map(|entry| entry.reservation)
}

pub(super) struct Activity {
    actors: Arc<Actors>,
    state: Arc<StudioState>,
    session: String,
}

impl Drop for Activity {
    fn drop(&mut self) {
        if let Some(reservation) = self.actors.finish(&self.session) {
            enqueue(&self.state, &self.session, reservation);
        }
    }
}

fn enqueue(state: &StudioState, session: &str, reservation: Reservation) {
    let Some(host) = state.host.capture_current().filter(|host| host.is_ready()) else {
        return;
    };
    let actor = format!("agent:mcp:{session}");
    if host_actor(&actor) {
        reservation.send(Retirement { actor, host });
    }
}

pub(in crate::studio) fn start(state: Weak<StudioState>, mut queue: mpsc::Receiver<Retirement>) {
    tauri::async_runtime::spawn(async move {
        while let Some(retirement) = queue.recv().await {
            let Some(state) = state.upgrade() else { return };
            let _lease = state.host.lease();
            let until = tokio::time::Instant::now() + Duration::from_secs(42);
            while tokio::time::Instant::now() < until {
                if !state
                    .host
                    .capture_current()
                    .is_some_and(|host| Arc::ptr_eq(&host, &retirement.host))
                    || !retirement.host.is_ready()
                {
                    break;
                }
                let Ok(id) = state.host.next_request_id() else {
                    break;
                };
                let duration = until
                    .saturating_duration_since(tokio::time::Instant::now())
                    .min(Duration::from_secs(30));
                match retirement.host.request(
                    id,
                    "drawing.retire",
                    json!({"actor": retirement.actor}),
                    duration,
                ) {
                    Ok(mut ticket) => {
                        // Cleanup may time out behind an active call without terminating its host.
                        match tokio::time::timeout(duration, ticket.settle()).await {
                            Ok(settled) if settled.result.is_ok() => break,
                            Ok(settled)
                                if settled.result.as_ref().is_err_and(|error| {
                                    matches!(error.code.as_str(), "busy" | "timeout")
                                }) => {}
                            Err(_) => {}
                            Ok(_) => break,
                        }
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                    Err(error) if error.code == "busy" => {
                        tokio::time::sleep(Duration::from_millis(50)).await
                    }
                    Err(_) => break,
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drawing_retirement_waits_for_the_last_edit_and_releases_its_reserved_slot() {
        let (queue, _receiver) = mpsc::channel(1);
        let actors = Actors::default();
        actors.begin("a", &queue, || true).unwrap();
        actors.begin("a", &queue, || true).unwrap();
        assert_eq!(actors.begin("b", &queue, || true).unwrap_err().code, "busy");
        assert!(actors.end_session("ignored").is_none());
        assert!(actors.end_session("a").is_none());
        assert!(actors.begin("a", &queue, || true).is_err());
        assert!(actors.finish("a").is_none());
        let reserved = actors.finish("a").expect("the last call owns cleanup");
        assert!(actors.end_session("a").is_none());
        assert_eq!(queue.capacity(), 0);
        drop(reserved);
        assert_eq!(queue.capacity(), 1);
    }

    #[test]
    fn a_revoked_callback_cannot_create_a_new_history_slot() {
        let (queue, _receiver) = mpsc::channel(1);
        let actors = Actors::default();
        assert!(actors.end_session("ended-before-worker").is_none());
        let error = actors
            .begin("ended-before-worker", &queue, || false)
            .unwrap_err();
        assert_eq!(error.code, "not_allowed");
        assert_eq!(queue.capacity(), 1);
    }
}

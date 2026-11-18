//! One bounded worker retains exact old-process correlations after revocation.
use std::sync::atomic::Ordering;
use std::sync::{Arc, Weak};
use std::time::Duration;

use serde_json::json;
use tokio::sync::Notify;

use super::{
    host::{Connection, RequestTicket},
    state::{ClientBinding, Project, StudioState},
};

const MAX_IN_FLIGHT: usize = 16;

struct Flight {
    project: Arc<Project>,
    client: String,
    generation: u64,
    owner: u64,
    host: Arc<Connection>,
    ticket: RequestTicket,
    _lease: super::host_bridge::OwnedLease,
}

pub(crate) fn start(state: Weak<StudioState>, wake: Arc<Notify>) {
    tauri::async_runtime::spawn(async move {
        let mut flights = Vec::new();
        loop {
            let Some(owner) = state.upgrade() else {
                return;
            };
            poll(&owner, &mut flights);
            dispatch(&owner, &mut flights);
            drop(owner);
            tokio::select! {
                _=wake.notified()=>{},
                _=tokio::time::sleep(Duration::from_millis(250))=>{},
            }
        }
    });
}

fn poll(state: &StudioState, flights: &mut Vec<Flight>) {
    flights.retain_mut(|flight| {
        let confirmed = flight.ticket.try_settle().is_some_and(|settled| {
            settled.confirmed
                && match settled.result {
                    Ok(value) => value.as_object().is_some_and(|value| value.is_empty()),
                    Err(error) => error.code == "not_found",
                }
        });
        if confirmed || flight.host.has_exited() {
            remove(state, flight);
            false
        } else {
            true
        }
    });
}

fn dispatch(state: &StudioState, flights: &mut Vec<Flight>) {
    let projects = state
        .projects
        .lock()
        .map(|projects| projects.values().cloned().collect::<Vec<_>>())
        .unwrap_or_default();
    for project in projects {
        project.reap_dead_clients();
        if flights.len() >= MAX_IN_FLIGHT {
            return;
        }
        let Ok(mut clients) = project.clients.lock() else {
            continue;
        };
        for (client, binding) in clients.iter_mut() {
            if flights.len() >= MAX_IN_FLIGHT {
                return;
            }
            let ClientBinding::Closing {
                generation,
                owner,
                dispatched,
                host,
            } = binding
            else {
                continue;
            };
            if *dispatched || !host.alive.load(Ordering::Acquire) {
                continue;
            }
            let Ok(id) = state.host.next_request_id() else {
                return;
            };
            let lease = state.host.owned_lease();
            let Ok(ticket) = host.request(
                id,
                "project.close",
                json!({"projectId":project.id,"clientId":client}),
                Duration::from_secs(30),
            ) else {
                continue;
            };
            *dispatched = true;
            flights.push(Flight {
                project: project.clone(),
                client: client.clone(),
                generation: *generation,
                owner: *owner,
                host: host.clone(),
                ticket,
                _lease: lease,
            });
        }
    }
}

fn remove(state: &StudioState, flight: &Flight) {
    let same = state.projects.lock().is_ok_and(|projects| {
        projects
            .get(&flight.project.id)
            .is_some_and(|project| Arc::ptr_eq(project, &flight.project))
    });
    if !same {
        return;
    }
    if let Ok(mut clients) = flight.project.clients.lock() {
        let same = clients.get(&flight.client).is_some_and(|binding| {
            matches!(binding,
            ClientBinding::Closing {generation,owner,host,..} if *generation==flight.generation
                && *owner==flight.owner && Arc::ptr_eq(host,&flight.host))
        });
        if same {
            clients.remove(&flight.client);
        }
    }
}

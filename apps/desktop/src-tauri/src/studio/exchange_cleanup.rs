use std::sync::{Arc, Weak};
use std::time::Duration;

use super::{
    blobs::BlobExchange,
    exchange_record::{Phase, Record},
    host::errors,
};

pub(super) fn start(weak: Weak<BlobExchange>, wake: Arc<tokio::sync::Notify>) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {_=wake.notified()=>{},_=tokio::time::sleep(Duration::from_millis(25))=>{}}
            let Some(exchange) = weak.upgrade() else {
                return;
            };
            let rows = exchange
                .records
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .values()
                .cloned()
                .collect::<Vec<_>>();
            for row in rows {
                poll(&exchange, row);
            }
        }
    });
}

fn poll(exchange: &Arc<BlobExchange>, row: Arc<Record>) {
    let mut state = row.state.lock().unwrap_or_else(|error| error.into_inner());
    if let Phase::Accepted(ticket) = &mut state.phase {
        if let Some(settlement) = ticket.try_settle() {
            if settlement.confirmed {
                state.result = Some(settlement.into_call_result());
                state.phase = Phase::Cleanup;
            } else {
                if let Some(sender) = state.sender.take() {
                    let _ = sender.send(settlement.into_call_result());
                }
                state.phase = Phase::WaitingForExit;
            }
        }
    }
    if matches!(state.phase, Phase::Accepted(_) | Phase::WaitingForExit)
        && row.connection.has_exited()
    {
        state.result = Some(Err(errors::unavailable().into()));
        state.phase = Phase::Cleanup;
    }
    if !matches!(state.phase, Phase::Cleanup) {
        return;
    }
    let Ok(io) = exchange.io.clone().try_acquire_owned() else {
        return;
    };
    state.phase = Phase::Cleaning;
    drop(state);
    let exchange = exchange.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Replacement or changed ancestors preserve the unowned path.
        let _ = row.file.remove_after_settlement();
        {
            let mut records = exchange
                .records
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if records
                .get(&row.id)
                .is_some_and(|current| Arc::ptr_eq(current, &row))
            {
                records.remove(&row.id);
            }
        }
        // Return file capacity before exposing a response that may itself require a file read.
        drop(io);
        drop(
            row.capacity
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .take(),
        );
        let mut state = row.state.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(sender) = state.sender.take() {
            let _ = sender.send(
                state
                    .result
                    .take()
                    .unwrap_or_else(|| Err(errors::unavailable().into())),
            );
        }
    });
}

use std::sync::{Arc, Mutex};

use serde_json::Value;
use tokio::sync::{oneshot, OwnedSemaphorePermit};

use super::{
    exchange_file::OwnedFile,
    fonts::ScannedFonts,
    host::{CallFailure, Connection, RequestTicket},
    state::Project,
};

pub(super) enum Phase {
    Prepared,
    Accepted(RequestTicket),
    WaitingForExit,
    Cleanup,
    Cleaning,
}

pub(super) struct State {
    pub(super) phase: Phase,
    pub(super) sender: Option<oneshot::Sender<Result<Value, CallFailure>>>,
    pub(super) result: Option<Result<Value, CallFailure>>,
}

pub(super) struct Record {
    pub(super) id: String,
    pub(super) file: OwnedFile,
    pub(super) project: Option<Arc<Project>>,
    pub(super) fonts: Option<Arc<ScannedFonts>>,
    pub(super) connection: Arc<Connection>,
    pub(super) state: Mutex<State>,
    // The row outlives any waiter, synthetic disconnect, account fence or path deletion.
    pub(super) capacity: Mutex<Option<OwnedSemaphorePermit>>,
}

impl Record {
    pub(super) fn abandon_unsent(&self) {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        if matches!(state.phase, Phase::Prepared) {
            state.phase = Phase::Cleanup;
        }
    }
}

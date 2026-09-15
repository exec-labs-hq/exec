use std::sync::{Arc, Mutex};

use super::super::types::MAX_RESUME_TICKETS;
use crate::terminal_agents::ResolvedLaunch;

/// A resolved Terminal launch, held natively until its tab starts.
///
/// The ticket is redeemable more than once on purpose. A terminal tab that
/// respawns - because its process exited and the person restarted it, or
/// because the view remounted - must start the same session it started before,
/// from the same immutable launch snapshot. Making the ticket single-use would
/// have turned that into a silently different terminal.
#[derive(Debug, Clone)]
pub struct ResumeTicket {
    pub ticket_id: String,
    /// The account that was signed in when this was minted. A ticket is not
    /// transferable: after an account switch it names a launch that the new
    /// account never authorized.
    pub user_id: String,
    pub thread_id: String,
    pub launch: ResolvedLaunch,
    pub provider_id: &'static str,
    pub native_session_id: String,
}

/// Process-local ticket book.
///
/// Bounded, and deliberately not durable: a ticket names a program resolved
/// from what was true a moment ago, and an application restart must re-resolve
/// rather than replay.
pub struct TicketBook {
    tickets: Mutex<Vec<Arc<ResumeTicket>>>,
}

impl TicketBook {
    pub fn new() -> Self {
        Self {
            tickets: Mutex::new(Vec::new()),
        }
    }

    /// Reuse the ticket for this exact session if one exists, so two clicks on
    /// `Resume` cannot produce two terminals running the same session.
    pub fn issue(
        &self,
        user_id: &str,
        thread_id: &str,
        provider_id: &'static str,
        native_session_id: &str,
        launch: ResolvedLaunch,
    ) -> Arc<ResumeTicket> {
        let mut tickets = self
            .tickets
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(existing) = tickets.iter().find(|ticket| {
            ticket.user_id == user_id
                && ticket.provider_id == provider_id
                && ticket.native_session_id == native_session_id
                && ticket.thread_id == thread_id
        }) {
            return existing.clone();
        }
        let ticket = Arc::new(ResumeTicket {
            ticket_id: format!("at_{}", uuid::Uuid::new_v4().simple()),
            user_id: user_id.to_string(),
            thread_id: thread_id.to_string(),
            launch,
            provider_id,
            native_session_id: native_session_id.to_string(),
        });
        tickets.push(ticket.clone());
        while tickets.len() > MAX_RESUME_TICKETS {
            tickets.remove(0);
        }
        ticket
    }

    /// Resolve a ticket for the account that minted it.
    ///
    /// The user is checked here rather than by the caller, because "whose
    /// ticket is this" is the only question that makes a ticket safe to redeem.
    pub fn redeem(&self, user_id: &str, ticket_id: &str) -> Option<Arc<ResumeTicket>> {
        // An id longer than anything this issues is refused before it is used
        // as a lookup key at all.
        if ticket_id.len() > 64 {
            return None;
        }
        let tickets = self
            .tickets
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        tickets
            .iter()
            .find(|ticket| ticket.ticket_id == ticket_id && ticket.user_id == user_id)
            .cloned()
    }

    /// Drop every ticket belonging to one account.
    pub fn forget_user(&self, user_id: &str) {
        if let Ok(mut tickets) = self.tickets.lock() {
            tickets.retain(|ticket| ticket.user_id != user_id);
        }
    }
}

impl Default for TicketBook {
    fn default() -> Self {
        Self::new()
    }
}

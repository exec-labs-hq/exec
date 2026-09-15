//! Internal component of the agent-session boundary.

use std::sync::{Arc, Mutex};

use super::{
    catalog::AgentSessionCatalog,
    resume::{self, TicketBook},
};

/// One composed continuation, held natively until it is delivered.
///
/// The handover never crosses to the renderer. An earlier version returned it
/// so the renderer could pass it to the send path, which put the text into the
/// least-trusted layer for no benefit: JavaScript had nothing to do with it
/// except hand it straight back. The renderer carries a ticket instead, and the
/// delivering command - `harness_session_send` for a Managed destination,
/// `pty_write_agent_prompt` for a Terminal one - redeems it natively.
///
/// Single use, unlike a resume ticket. Delivering the same continuation twice
/// would send one handover as two messages.
pub struct ContinuationTicket {
    ticket_id: String,
    user_id: String,
    /// The agent this handover was composed for.
    ///
    /// Checked at delivery. A handover names a specific prior session, and
    /// redirecting it to an agent the person did not choose would hand that
    /// session to a vendor they never picked.
    pub destination: ContinuationDestination,
    pub prompt: String,
    pub display_text: String,
}

/// Where a continuation is being delivered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ContinuationDestination {
    /// A Harness Host chat agent, by harness id.
    Managed(String),
    /// A curated Terminal agent, by catalog id.
    Terminal(String),
}

/// Everything the feature holds between calls. Tauri managed state.
pub struct AgentSessionService {
    pub catalog: Arc<AgentSessionCatalog>,
    pub tickets: TicketBook,
    leases: resume::SessionLeases,
    continuations: Mutex<Vec<ContinuationTicket>>,
}

impl AgentSessionService {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            catalog: AgentSessionCatalog::new(),
            tickets: TicketBook::new(),
            leases: resume::SessionLeases::new(),
            continuations: Mutex::new(Vec::new()),
        })
    }

    /// Redeem a Terminal resume ticket into a launch. Called by `pty.rs`.
    ///
    /// A ticket is the deduplication mechanism as well as the launch: issuing
    /// is keyed by `(thread, provider, native session)`, so a second Resume of
    /// the same session returns the same ticket id, and the renderer focuses
    /// the tab already holding it instead of starting a second copy.
    pub fn redeem_ticket(
        &self,
        user_id: &str,
        ticket_id: &str,
    ) -> Option<Arc<resume::ResumeTicket>> {
        self.tickets.redeem(user_id, ticket_id)
    }

    /// Claim the one live terminal allowed to hold one provider session.
    ///
    /// `is_live` is asked of the PTY manager, so a holder that died without
    /// releasing does not block the session forever.
    pub fn claim_terminal_session(
        &self,
        ticket: &resume::ResumeTicket,
        holder: &str,
        is_live: &dyn Fn(&str) -> bool,
    ) -> Result<(), String> {
        self.leases.claim(
            &ticket.user_id,
            ticket.provider_id,
            &ticket.native_session_id,
            holder,
            is_live,
        )
    }

    /// Release whatever session one terminal held.
    pub fn release_terminal_session(&self, holder: &str) {
        self.leases.release(holder);
    }

    /// Take one composed continuation for delivery. Single use.
    pub fn take_continuation(&self, user_id: &str, ticket_id: &str) -> Option<ContinuationTicket> {
        if ticket_id.len() > 64 {
            return None;
        }
        let mut continuations = self
            .continuations
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let index = continuations
            .iter()
            .position(|ticket| ticket.ticket_id == ticket_id && ticket.user_id == user_id)?;
        Some(continuations.remove(index))
    }

    pub fn issue_continuation(
        &self,
        user_id: &str,
        destination: ContinuationDestination,
        prompt: String,
        display_text: String,
    ) -> String {
        let ticket_id = format!("ac_{}", uuid::Uuid::new_v4().simple());
        let mut continuations = self
            .continuations
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        // Bounded, and dropped oldest first. A handover nobody delivered is
        // held in memory, so this must not accumulate.
        while continuations.len() >= MAX_PENDING_CONTINUATIONS {
            continuations.remove(0);
        }
        continuations.push(ContinuationTicket {
            ticket_id: ticket_id.clone(),
            user_id: user_id.to_string(),
            destination,
            prompt,
            display_text,
        });
        ticket_id
    }

    /// Drop everything belonging to one account.
    ///
    /// Called when the signed-in user changes. Snapshots hold row metadata and
    /// private source paths, tickets hold resolved command lines, and pending
    /// continuations hold handover text. None of that may outlive the session
    /// that authorized it.
    pub fn forget_user(&self, user_id: &str) {
        self.catalog.forget_user(user_id);
        self.tickets.forget_user(user_id);
        self.leases.forget_user(user_id);
        if let Ok(mut continuations) = self.continuations.lock() {
            continuations.retain(|ticket| ticket.user_id != user_id);
        }
    }
}

/// Composed continuations awaiting delivery.
const MAX_PENDING_CONTINUATIONS: usize = 8;

//! Who may drive Computer use, and who is waiting for it.
//!
//! One agent display and one pointer exist, so agents take turns: the session that
//! opened an application owns it until it ends, goes quiet, or the person closes it.
//! The rules live here, free of clocks and native calls, so each can be tested alone.

use std::time::{Duration, Instant};

/// An owner who has not acted for this long yields to an agent that is waiting.
pub(super) const IDLE_AFTER: Duration = Duration::from_secs(60);
/// Waiters each hold a tool worker while they wait, so only a few may.
pub(super) const MAX_WAITERS: usize = 4;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Turn {
    /// The slot is the caller's to open.
    Granted,
    /// The caller already has Computer use open.
    AlreadyYours,
    /// Another agent has it: the caller is queued and should ask again.
    Wait,
    /// Too many agents are already waiting.
    Full,
    /// The person closed the display after this caller began waiting.
    ClosedByPerson,
}

#[derive(Default)]
pub(super) struct Lease {
    owner: Option<String>,
    last_used: Option<Instant>,
    waiters: Vec<String>,
}

impl Lease {
    pub(super) fn grant(&mut self, session: &str, now: Instant) {
        self.owner = Some(session.to_owned());
        self.last_used = Some(now);
    }

    pub(super) fn owned_by(&self, session: &str) -> bool {
        self.owner.as_deref() == Some(session)
    }

    /// `session` is using Computer use now. Only the owner's use counts.
    pub(super) fn touch(&mut self, session: &str, now: Instant) -> bool {
        let owns = self.owned_by(session);
        if owns {
            self.last_used = Some(now);
        }
        owns
    }

    pub(super) fn clear_owner(&mut self) {
        self.owner = None;
        self.last_used = None;
    }

    /// `session` ended: it can no longer drive, and no longer waits.
    pub(super) fn release(&mut self, session: &str) {
        if self.owned_by(session) {
            self.clear_owner();
        }
        self.waiters.retain(|waiter| waiter != session);
    }

    pub(super) fn release_all(&mut self) {
        self.clear_owner();
        self.waiters.clear();
    }

    pub(super) fn stop_waiting(&mut self, session: &str) {
        self.waiters.retain(|waiter| waiter != session);
    }

    /// Decide `session`'s `computer_open` while an application is `open` or not, and
    /// whether the person `holds` it. A held or recently used slot is never taken.
    pub(super) fn decide(&mut self, session: &str, now: Instant, open: bool, holds: bool) -> Turn {
        if open && self.owned_by(session) {
            return Turn::AlreadyYours;
        }
        let free = !open || (!holds && self.unused(now));
        let first = self.waiters.first().is_none_or(|waiter| waiter == session);
        if free && first {
            self.stop_waiting(session);
            return Turn::Granted;
        }
        if self.waiters.iter().any(|waiter| waiter == session) {
            return Turn::Wait;
        }
        if self.waiters.len() >= MAX_WAITERS {
            return Turn::Full;
        }
        self.waiters.push(session.to_owned());
        Turn::Wait
    }

    /// No owner is left, or the owner has been quiet long enough to yield.
    fn unused(&self, now: Instant) -> bool {
        self.last_used
            .is_none_or(|at| now.saturating_duration_since(at) >= IDLE_AFTER)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn later(from: Instant, seconds: u64) -> Instant {
        from + Duration::from_secs(seconds)
    }

    fn owned(by: &str, at: Instant) -> Lease {
        let mut lease = Lease::default();
        lease.grant(by, at);
        lease
    }

    #[test]
    fn a_free_slot_is_granted_at_once() {
        let mut lease = Lease::default();
        assert_eq!(
            lease.decide("a", Instant::now(), false, false),
            Turn::Granted
        );
    }

    #[test]
    fn an_owner_asking_again_is_told_it_already_has_it() {
        let t0 = Instant::now();
        let mut lease = owned("a", t0);
        assert_eq!(lease.decide("a", t0, true, false), Turn::AlreadyYours);
    }

    #[test]
    fn another_agent_waits_while_the_owner_is_active() {
        let t0 = Instant::now();
        let mut lease = owned("a", t0);
        assert_eq!(lease.decide("b", later(t0, 5), true, false), Turn::Wait);
    }

    #[test]
    fn an_owner_idle_past_the_limit_yields_to_a_waiter() {
        let t0 = Instant::now();
        let mut lease = owned("a", t0);
        assert_eq!(lease.decide("b", later(t0, 59), true, false), Turn::Wait);
        assert_eq!(lease.decide("b", later(t0, 61), true, false), Turn::Granted);
    }

    #[test]
    fn using_it_keeps_the_owner_from_going_idle() {
        let t0 = Instant::now();
        let mut lease = owned("a", t0);
        assert!(lease.touch("a", later(t0, 50)));
        assert_eq!(lease.decide("b", later(t0, 100), true, false), Turn::Wait);
    }

    #[test]
    fn only_the_owner_can_touch() {
        let t0 = Instant::now();
        let mut lease = owned("a", t0);
        assert!(!lease.touch("b", later(t0, 50)));
        assert_eq!(lease.decide("b", later(t0, 61), true, false), Turn::Granted);
    }

    #[test]
    fn the_person_holding_control_is_never_overridden() {
        let t0 = Instant::now();
        let mut lease = owned("a", t0);
        assert_eq!(lease.decide("b", later(t0, 600), true, true), Turn::Wait);
    }

    #[test]
    fn an_owner_whose_session_ended_frees_the_slot_for_the_next_agent() {
        let t0 = Instant::now();
        let mut lease = owned("a", t0);
        lease.release("a");
        assert_eq!(lease.decide("b", t0, true, false), Turn::Granted);
    }

    #[test]
    fn waiters_are_served_in_arrival_order() {
        let t0 = Instant::now();
        let mut lease = owned("a", t0);
        assert_eq!(lease.decide("b", t0, true, false), Turn::Wait);
        assert_eq!(lease.decide("c", t0, true, false), Turn::Wait);
        lease.release("a");
        assert_eq!(lease.decide("c", t0, true, false), Turn::Wait, "b is first");
        assert_eq!(lease.decide("b", t0, true, false), Turn::Granted);
    }

    #[test]
    fn a_waiter_that_leaves_no_longer_blocks_the_line() {
        let t0 = Instant::now();
        let mut lease = owned("a", t0);
        assert_eq!(lease.decide("b", t0, true, false), Turn::Wait);
        lease.release("a");
        lease.stop_waiting("b");
        assert_eq!(lease.decide("c", t0, true, false), Turn::Granted);
    }

    #[test]
    fn the_line_is_bounded() {
        let t0 = Instant::now();
        let mut lease = owned("a", t0);
        for n in 0..MAX_WAITERS {
            assert_eq!(lease.decide(&format!("w{n}"), t0, true, false), Turn::Wait);
        }
        assert_eq!(lease.decide("late", t0, true, false), Turn::Full);
        assert_eq!(
            lease.decide("w0", t0, true, false),
            Turn::Wait,
            "already queued"
        );
    }

    #[test]
    fn an_ended_connection_empties_the_lease() {
        let t0 = Instant::now();
        let mut lease = owned("a", t0);
        let _ = lease.decide("b", t0, true, false);
        lease.release_all();
        assert_eq!(lease.decide("c", t0, true, false), Turn::Granted);
    }
}

#[cfg(test)]
#[path = "lease_state_tests.rs"]
mod state_tests;

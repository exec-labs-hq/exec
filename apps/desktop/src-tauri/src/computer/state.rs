//! Session authority and display ownership for Computer use.
use super::display::{ComputerDisplayManager, DisplayGeometry};
use super::lease::{Lease, Turn};
use std::sync::Mutex;
use std::time::Instant;

pub const MAX_COMPUTER_SURFACES: usize = 1;
const CHANGED: &str = "Computer use changed.";
#[derive(Default)]
struct Session {
    revision: u64,
    taken_over: bool,
    target: Option<String>,
    lease: Lease,
    /// How many times the person has closed Computer use.
    closes: u64,
}
#[derive(Default)]
pub struct ComputerState {
    session: Mutex<Session>,
    display_manager: ComputerDisplayManager,
}
impl ComputerState {
    fn change(&self, update: impl FnOnce(&mut Session)) -> u64 {
        if let Ok(mut session) = self.session.lock() {
            session.revision = session.revision.wrapping_add(1);
            update(&mut session);
            session.revision
        } else {
            u64::MAX
        }
    }
    pub fn revision(&self) -> u64 {
        self.session.lock().map_or(u64::MAX, |s| s.revision)
    }
    pub fn is_current(&self, revision: u64) -> bool {
        self.session.lock().is_ok_and(|s| s.revision == revision)
    }
    pub fn input_refusal_for(&self, revision: u64) -> Option<&'static str> {
        let Ok(session) = self.session.lock() else {
            return Some(CHANGED);
        };
        if session.revision != revision {
            Some(CHANGED)
        } else {
            Self::refusal(&session)
        }
    }
    pub fn start_session(
        &self,
        revision: u64,
        target: String,
        owner: &str,
        now: Instant,
    ) -> Result<(), &'static str> {
        let mut session = self.session.lock().map_err(|_| CHANGED)?;
        if session.revision != revision || session.target.is_some() {
            return Err(CHANGED);
        }
        session.revision = session.revision.wrapping_add(1);
        session.target = Some(target);
        session.taken_over = false;
        session.lease.grant(owner, now);
        Ok(())
    }
    pub fn resume(&self, revision: u64) -> Result<(), &'static str> {
        let mut session = self.session.lock().map_err(|_| CHANGED)?;
        if session.revision != revision || session.target.is_none() {
            return Err(CHANGED);
        }
        session.revision = session.revision.wrapping_add(1);
        session.taken_over = false;
        Ok(())
    }
    pub fn take_over(&self) -> u64 {
        self.change(|s| s.taken_over = true)
    }
    #[cfg(test)]
    pub fn reset(&self) {
        self.change(|s| s.taken_over = false);
    }
    #[cfg(test)]
    pub fn is_taken_over(&self) -> bool {
        self.session.lock().map_or(true, |s| s.taken_over)
    }
    #[cfg(test)]
    pub fn set_target_app(&self, app: Option<String>) {
        self.change(|s| s.target = app);
    }
    pub fn target_app(&self) -> Option<String> {
        self.session.lock().ok().and_then(|s| s.target.clone())
    }
    pub fn display_geometry(&self) -> DisplayGeometry {
        self.display_manager.geometry()
    }
    /// Main thread only.
    pub fn acquire_display(&self) -> DisplayGeometry {
        self.display_manager.acquire()
    }
    /// Main thread only.
    pub fn release_display(&self) {
        self.display_manager.release();
    }
    pub fn is_active(&self) -> bool {
        self.target_app().is_some()
    }
    pub fn active_surface_count(&self) -> usize {
        usize::from(self.is_active())
    }
    /// The person closed Computer use: nobody owns it, and agents waiting for it are told.
    pub fn end_session(&self) -> u64 {
        self.change(|s| {
            s.target = None;
            s.taken_over = false;
            s.lease.clear_owner();
            s.closes = s.closes.wrapping_add(1);
        })
    }
    pub fn person_closes(&self) -> u64 {
        self.session.lock().map_or(u64::MAX, |s| s.closes)
    }
    /// Ask for the slot on `session`'s behalf. An application left behind by an ended
    /// or idle owner is cleared first, so the caller opens onto a clean session.
    pub(super) fn request_turn(&self, session: &str, now: Instant) -> Turn {
        let Ok(mut guard) = self.session.lock() else {
            return Turn::Full;
        };
        let current = &mut *guard;
        let open = current.target.is_some();
        let turn = current.lease.decide(session, now, open, current.taken_over);
        if turn == Turn::Granted && open {
            current.revision = current.revision.wrapping_add(1);
            current.target = None;
            current.lease.clear_owner();
        }
        turn
    }
    /// Whether `session` may use an open application. Using it counts as activity.
    /// With nothing open there is nothing to refuse: the caller is told to open one.
    pub fn may_drive(&self, session: &str, now: Instant) -> bool {
        self.session
            .lock()
            .is_ok_and(|mut s| s.target.is_none() || s.lease.touch(session, now))
    }
    pub fn stop_waiting(&self, session: &str) {
        if let Ok(mut s) = self.session.lock() {
            s.lease.stop_waiting(session);
        }
    }
    /// `session` ended. Its application stays open for the next agent or the person.
    pub fn release_session(&self, session: &str) {
        if let Ok(mut s) = self.session.lock() {
            s.lease.release(session);
        }
    }
    pub fn release_all_sessions(&self) {
        if let Ok(mut s) = self.session.lock() {
            s.lease.release_all();
        }
    }
    fn refusal(session: &Session) -> Option<&'static str> {
        if session.taken_over {
            Some("The person took over control.")
        } else if session.target.is_none() {
            Some("Computer use is not active. The person closed it.")
        } else {
            None
        }
    }
    pub fn input_refusal(&self) -> Option<&'static str> {
        self.session
            .lock()
            .map_or(Some(CHANGED), |s| Self::refusal(&s))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_takeover_lifecycle() {
        let state = ComputerState::default();
        assert!(!state.is_taken_over());
        state.take_over();
        assert!(state.is_taken_over());
        state.reset();
        assert!(!state.is_taken_over());
    }

    #[test]
    fn test_target_app() {
        let state = ComputerState::default();
        assert_eq!(state.target_app(), None);
        state.set_target_app(Some("Google Chrome".into()));
        assert_eq!(state.target_app(), Some("Google Chrome".into()));
        state.set_target_app(None);
        assert_eq!(state.target_app(), None);
    }

    #[test]
    fn agent_input_is_refused_outside_an_open_session() {
        let state = ComputerState::default();
        assert!(state.input_refusal().is_some(), "no session was opened");

        state.set_target_app(Some("Calculator".into()));
        assert_eq!(state.input_refusal(), None);

        state.take_over();
        assert_eq!(state.input_refusal(), Some("The person took over control."));

        state.end_session();
        assert!(!state.is_active());
        assert!(!state.is_taken_over());
        assert!(
            state.input_refusal().is_some(),
            "the person closed the mirror"
        );
    }

    #[test]
    fn active_surface_count_is_bounded_by_the_current_single_surface_model() {
        let state = ComputerState::default();
        assert_eq!(state.active_surface_count(), 0);
        assert_eq!(MAX_COMPUTER_SURFACES, 1);

        state.set_target_app(Some("Calculator".into()));
        assert_eq!(state.active_surface_count(), 1);
    }
}

#[cfg(test)]
mod cancellation_tests {
    use super::*;
    #[test]
    fn returning_control_does_not_revive_an_old_action() {
        let state = ComputerState::default();
        state.set_target_app(Some("Calculator".into()));
        let revision = state.revision();
        state.take_over();
        state.reset();
        assert!(state.input_refusal_for(revision).is_some());
        assert!(state.input_refusal_for(state.revision()).is_none());
    }
    #[test]
    fn reopening_same_application_does_not_revive_an_old_action() {
        let state = ComputerState::default();
        state.set_target_app(Some("Calculator".into()));
        let revision = state.revision();
        state.end_session();
        state.set_target_app(Some("Calculator".into()));
        assert!(state.input_refusal_for(revision).is_some());
    }
}

#[cfg(test)]
mod transition_tests {
    use super::*;
    #[test]
    fn closing_during_open_prevents_session_commit() {
        let state = ComputerState::default();
        let opening = state.revision();
        state.end_session();
        assert!(state
            .start_session(opening, "Calculator".into(), "a", Instant::now())
            .is_err());
        assert!(!state.is_active());
    }
    #[test]
    fn takeover_during_window_return_prevents_resume() {
        let state = ComputerState::default();
        state
            .start_session(state.revision(), "Calculator".into(), "a", Instant::now())
            .unwrap();
        let returning = state.take_over();
        state.take_over();
        assert!(state.resume(returning).is_err());
        assert!(state.is_taken_over());
    }
    #[test]
    fn successful_open_and_return_invalidate_previous_revisions() {
        let state = ComputerState::default();
        let opening = state.revision();
        state
            .start_session(opening, "Calculator".into(), "a", Instant::now())
            .unwrap();
        assert!(!state.is_current(opening));
        let takeover = state.take_over();
        state.resume(takeover).unwrap();
        assert!(!state.is_current(takeover));
        assert!(state.input_refusal_for(state.revision()).is_none());
    }
}

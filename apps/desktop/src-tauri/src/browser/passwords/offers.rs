//! When to offer "Save password?", per tab, in memory only.
//!
//! A sign-in is seen in three moments, and only the last one prompts:
//!
//! ```text
//!   identifier  "email@x.com" typed on a page without a password (2-step sign-in)
//!   captured    a password field was submitted        -> staged, not offered yet
//!   committed   the page moved on (new page load, or the form went away)
//!               -> the staged sign-in becomes one offer the UI can show
//! ```
//!
//! Waiting for the page to move on means pressing "show password" or a
//! half-typed submit never prompts. Each tab holds at most one identifier, one
//! staged sign-in, and one offer, each with a short lifetime, so memory is
//! bounded by open tabs. Passwords are wiped from memory when dropped.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use zeroize::Zeroizing;

const IDENTIFIER_TTL: Duration = Duration::from_secs(5 * 60);
const STAGED_TTL: Duration = Duration::from_secs(2 * 60);

/// A sign-in seen on a page, not yet offered.
pub(crate) struct Captured {
    pub origin: String,
    pub username: String,
    pub password: Zeroizing<String>,
}

/// A sign-in the UI is offering to save.
pub(crate) struct Offer {
    pub id: String,
    pub origin: String,
    pub username: String,
    pub password: Zeroizing<String>,
}

#[derive(Default)]
struct TabSlot {
    identifier: Option<(String, String, Instant)>,
    staged: Option<(Captured, Instant)>,
    offer: Option<Offer>,
}

#[derive(Default)]
pub(crate) struct PasswordTabs {
    tabs: HashMap<String, TabSlot>,
}

impl PasswordTabs {
    /// A username was submitted without a password (first step of a 2-step
    /// sign-in). Remembered briefly for the password step on the same site.
    pub(crate) fn identifier(
        &mut self,
        label: &str,
        origin: String,
        username: String,
        now: Instant,
    ) {
        self.slot(label).identifier = Some((origin, username, now));
    }

    /// A password was submitted. An empty username is filled from a recent
    /// identifier on the same site.
    pub(crate) fn capture(&mut self, label: &str, mut captured: Captured, now: Instant) {
        let slot = self.slot(label);
        if captured.username.is_empty() {
            if let Some((origin, username, at)) = &slot.identifier {
                if *origin == captured.origin && now.duration_since(*at) <= IDENTIFIER_TTL {
                    captured.username = username.clone();
                }
            }
        }
        slot.staged = Some((captured, now));
    }

    /// The page moved on. Returns the staged sign-in if it is still fresh.
    pub(crate) fn commit(&mut self, label: &str, now: Instant) -> Option<Captured> {
        let slot = self.tabs.get_mut(label)?;
        let (captured, at) = slot.staged.take()?;
        (now.duration_since(at) <= STAGED_TTL).then_some(captured)
    }

    /// Show `offer` for the tab, replacing any earlier one. Only a tab that
    /// staged the sign-in has a slot; a tab closed meanwhile does not, so the
    /// offer is dropped (returns false) instead of outliving its tab.
    pub(crate) fn set_offer(&mut self, label: &str, offer: Offer) -> bool {
        match self.tabs.get_mut(label) {
            Some(slot) => {
                slot.offer = Some(offer);
                true
            }
            None => false,
        }
    }

    /// Take the tab's offer if `id` still names it (the person answered).
    pub(crate) fn take_offer(&mut self, label: &str, id: &str) -> Option<Offer> {
        let slot = self.tabs.get_mut(label)?;
        if slot.offer.as_ref().is_some_and(|offer| offer.id == id) {
            slot.offer.take()
        } else {
            None
        }
    }

    pub(crate) fn forget(&mut self, label: &str) {
        self.tabs.remove(label);
    }

    fn slot(&mut self, label: &str) -> &mut TabSlot {
        self.tabs.entry(label.to_owned()).or_default()
    }

    #[cfg(test)]
    fn tab_count(&self) -> usize {
        self.tabs.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn captured(origin: &str, username: &str, password: &str) -> Captured {
        Captured {
            origin: origin.to_owned(),
            username: username.to_owned(),
            password: Zeroizing::new(password.to_owned()),
        }
    }

    #[test]
    fn a_submitted_password_is_offered_only_once_the_page_moves_on() {
        let mut tabs = PasswordTabs::default();
        let now = Instant::now();

        assert!(tabs.commit("t", now).is_none());
        tabs.capture("t", captured("https://a.com", "me", "pw"), now);
        let committed = tabs.commit("t", now + Duration::from_secs(1)).unwrap();

        assert_eq!(
            (committed.username.as_str(), committed.password.as_str()),
            ("me", "pw")
        );
        assert!(tabs.commit("t", now).is_none(), "an offer is made once");
    }

    #[test]
    fn a_stale_capture_is_never_offered() {
        let mut tabs = PasswordTabs::default();
        let now = Instant::now();
        tabs.capture("t", captured("https://a.com", "me", "pw"), now);

        assert!(tabs
            .commit("t", now + STAGED_TTL + Duration::from_secs(1))
            .is_none());
    }

    #[test]
    fn two_step_sign_in_borrows_the_username_from_the_same_site_only() {
        let mut tabs = PasswordTabs::default();
        let now = Instant::now();
        tabs.identifier("t", "https://a.com".into(), "me@a.com".into(), now);

        tabs.capture("t", captured("https://a.com", "", "pw"), now);
        assert_eq!(tabs.commit("t", now).unwrap().username, "me@a.com");

        tabs.capture("t", captured("https://evil.com", "", "pw"), now);
        assert_eq!(tabs.commit("t", now).unwrap().username, "");
    }

    #[test]
    fn answering_needs_the_current_offer_id() {
        let mut tabs = PasswordTabs::default();
        let offer = |id: &str| Offer {
            id: id.to_owned(),
            origin: "https://a.com".into(),
            username: "me".into(),
            password: Zeroizing::new("pw".into()),
        };
        assert!(!tabs.set_offer("t", offer("orphan")), "no slot, no offer");
        tabs.identifier("t", "https://a.com".into(), "me".into(), Instant::now());
        tabs.set_offer("t", offer("old"));
        tabs.set_offer("t", offer("new"));

        assert!(tabs.take_offer("t", "old").is_none());
        assert!(tabs.take_offer("t", "new").is_some());
        assert!(tabs.take_offer("t", "new").is_none());
    }

    #[test]
    fn closing_a_tab_drops_everything_it_held() {
        let mut tabs = PasswordTabs::default();
        tabs.capture("t", captured("https://a.com", "me", "pw"), Instant::now());
        tabs.forget("t");

        assert_eq!(tabs.tab_count(), 0);
    }
}

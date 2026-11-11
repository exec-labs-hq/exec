//! A native auth admission establishes a call's immutable billing owner.
use exec_daemon::wire::WirePrincipal;
use std::collections::VecDeque;

const MAX_RETAINED: usize = 256;
#[derive(Default)]
pub(super) struct CallOwners {
    calls: VecDeque<(String, WirePrincipal)>,
    admissions: VecDeque<(u64, WirePrincipal)>,
}
impl CallOwners {
    pub(super) fn retain_auth(&mut self, generation: u64, owner: WirePrincipal) -> bool {
        if generation == 0 || self.admissions.iter().any(|(key, _)| *key == generation) {
            return false;
        }
        if self.admissions.len() == MAX_RETAINED {
            self.admissions.pop_front();
        }
        self.admissions.push_back((generation, owner));
        true
    }

    pub(super) fn owner(&mut self, record: &serde_json::Value) -> Option<WirePrincipal> {
        let kind = record["kind"].as_str()?;
        let id = if kind == "usage" {
            record["realtime_session_id"].as_str()?
        } else {
            record["id"].as_str()?
        };
        if id.is_empty() || id.len() > 256 {
            return None;
        }
        let admission = if kind == "session_started" {
            let generation = record["auth_generation"].as_u64()?;
            Some(
                self.admissions
                    .iter()
                    .find(|(key, _)| *key == generation)?
                    .1
                    .clone(),
            )
        } else {
            None
        };
        if let Some((_, owner)) = self.calls.iter().find(|(key, _)| key == id) {
            // End does not evict this pin: terminal usage can arrive later, including after logout.
            if admission.as_ref().is_some_and(|actor| {
                actor.user_id != owner.user_id || actor.organization_id != owner.organization_id
            }) {
                return None;
            }
            return Some(owner.clone());
        }
        let owner = admission?;
        if let Some(predecessor) = record["predecessor_id"].as_str() {
            let previous = &self.calls.iter().find(|(key, _)| key == predecessor)?.1;
            if previous.user_id != owner.user_id
                || previous.organization_id != owner.organization_id
            {
                return None;
            }
        }
        if self.calls.len() == MAX_RETAINED {
            self.calls.pop_front();
        }
        self.calls.push_back((id.to_owned(), owner.clone()));
        Some(owner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn actor(user: &str, org: &str) -> WirePrincipal {
        WirePrincipal {
            user_id: user.into(),
            organization_id: Some(org.into()),
            organization_role: None,
            user: None,
        }
    }
    fn pins() -> CallOwners {
        let mut pins = CallOwners::default();
        assert!(pins.retain_auth(41, actor("a", "original")));
        assert!(pins.retain_auth(42, actor("b", "replacement")));
        pins
    }
    #[test]
    fn a_delayed_first_start_uses_the_dial_admission_even_after_an_account_switch() {
        let mut pins = pins();
        let owner = pins
            .owner(&json!({"kind":"session_started","id":"late-start","auth_generation":41}))
            .unwrap();
        assert_eq!(owner.user_id, "a");
        assert_eq!(owner.organization_id.as_deref(), Some("original"));
        assert!(
            !pins.retain_auth(41, actor("b", "replacement")),
            "admissions can never be rebound"
        );
    }
    #[test]
    fn end_and_late_usage_keep_the_start_owner_after_account_or_workspace_switch() {
        let mut pins = pins();
        pins.owner(&json!({"kind":"session_started","id":"s","auth_generation":41}))
            .unwrap();
        for record in [
            json!({"kind":"session_ended","id":"s"}),
            json!({"kind":"usage","realtime_session_id":"s"}),
        ] {
            let owner = pins.owner(&record).unwrap();
            assert_eq!(owner.user_id, "a");
            assert_eq!(owner.organization_id.as_deref(), Some("original"));
        }
        assert!(pins
            .owner(&json!({"kind":"session_started","id":"s","auth_generation":42}))
            .is_none());
        assert!(pins
            .owner(&json!({"kind":"session_started","id":"s"}))
            .is_none());
        let rollover = pins.owner(&json!({"kind":"session_started","id":"rollover","predecessor_id":"s","auth_generation":41})).unwrap();
        assert_eq!(rollover.user_id, "a");
        assert!(pins.owner(&json!({"kind":"session_started","id":"foreign-rollover","predecessor_id":"s","auth_generation":42})).is_none());
    }
    #[test]
    fn missing_unknown_or_unbound_call_identity_never_invents_an_owner() {
        let mut pins = pins();
        for record in [
            json!({"kind":"session_started","id":"missing"}),
            json!({"kind":"session_started","id":"unknown","auth_generation":43}),
            json!({"kind":"usage","realtime_session_id":"unknown"}),
            json!({"kind":"session_ended","id":"unknown"}),
        ] {
            assert!(pins.owner(&record).is_none());
        }
    }
}

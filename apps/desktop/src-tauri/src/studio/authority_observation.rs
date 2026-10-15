//! Three fixed authority passes share only the active private UI opening owner.
#[cfg(any(test, feature = "isolated-release-qa"))]
use std::{
    sync::{Arc, Mutex},
    time::Instant,
};

#[derive(Clone, Copy)]
pub(crate) enum AuthorityPass {
    Initial,
    BeforeEffect,
    Final,
}

#[derive(Clone)]
pub(crate) struct AuthorityObservation {
    #[cfg(any(test, feature = "isolated-release-qa"))]
    active: Option<Arc<Mutex<Values>>>,
}

#[cfg(any(test, feature = "isolated-release-qa"))]
struct Values {
    admission: Option<f64>,
    passes: [Option<[f64; 3]>; 3],
    invalid: bool,
}

pub(crate) struct AuthorityClock {
    #[cfg(any(test, feature = "isolated-release-qa"))]
    active: Option<Clock>,
}

#[cfg(any(test, feature = "isolated-release-qa"))]
struct Clock {
    owner: AuthorityObservation,
    pass: usize,
    last: Instant,
    values: [f64; 3],
    recorded: usize,
}

impl AuthorityObservation {
    pub(crate) fn inert() -> Self {
        Self {
            #[cfg(any(test, feature = "isolated-release-qa"))]
            active: None,
        }
    }

    #[cfg(any(test, feature = "isolated-release-qa"))]
    pub(crate) fn observed() -> Self {
        Self {
            active: Some(Arc::new(Mutex::new(Values {
                admission: None,
                passes: [None; 3],
                invalid: false,
            }))),
        }
    }

    pub(crate) fn pass(&self, pass: AuthorityPass) -> AuthorityClock {
        #[cfg(not(any(test, feature = "isolated-release-qa")))]
        let _ = pass;
        AuthorityClock {
            #[cfg(any(test, feature = "isolated-release-qa"))]
            active: self.active.as_ref().map(|_| Clock {
                owner: self.clone(),
                pass: pass as usize,
                last: Instant::now(),
                values: [0.0; 3],
                recorded: 0,
            }),
        }
    }

    #[cfg(any(test, feature = "isolated-release-qa"))]
    pub(crate) fn admission_finished(&self, elapsed: f64) {
        if let Some(mut values) = self.active.as_ref().and_then(|owner| owner.lock().ok()) {
            if values.admission.is_some() || !elapsed.is_finite() || elapsed < 0.0 {
                values.invalid = true;
            } else {
                values.admission = Some(elapsed);
            }
        }
    }

    #[cfg(any(test, feature = "isolated-release-qa"))]
    pub(crate) fn values(&self) -> Option<serde_json::Value> {
        let values = self.active.as_ref()?.lock().ok()?;
        if values.invalid {
            return None;
        }
        let admission = values.admission?;
        let [Some(initial), Some(before), Some(final_pass)] = values.passes else {
            return None;
        };
        let passes = [initial, before, final_pass].map(|pass| {
            serde_json::json!({
                "nativeSessionMs":pass[0], "daemonRoundTripMs":pass[1], "nativePathMs":pass[2],
            })
        });
        Some(serde_json::json!({"admissionMs":admission,"passes":passes}))
    }
}

impl AuthorityClock {
    pub(crate) fn inert() -> Self {
        Self {
            #[cfg(any(test, feature = "isolated-release-qa"))]
            active: None,
        }
    }
    pub(crate) fn native_session_finished(&mut self) {
        self.mark(0);
    }
    pub(crate) fn daemon_finished(&mut self) {
        self.mark(1);
    }
    pub(crate) fn native_path_finished(&mut self) {
        self.mark(2);
    }

    fn mark(&mut self, index: usize) {
        #[cfg(any(test, feature = "isolated-release-qa"))]
        if self.active.is_some() {
            self.mark_at(index, Instant::now());
        }
        #[cfg(not(any(test, feature = "isolated-release-qa")))]
        let _ = index;
    }

    #[cfg(any(test, feature = "isolated-release-qa"))]
    fn mark_at(&mut self, index: usize, now: Instant) {
        let Some(mut clock) = self.active.take() else {
            return;
        };
        let elapsed = now
            .checked_duration_since(clock.last)
            .map(|duration| duration.as_secs_f64() * 1000.0);
        let valid = index == clock.recorded && elapsed.is_some_and(f64::is_finite);
        if !valid {
            if let Some(mut values) = clock
                .owner
                .active
                .as_ref()
                .and_then(|owner| owner.lock().ok())
            {
                values.invalid = true;
            }
            return;
        }
        clock.values[index] = elapsed.unwrap_or_default();
        clock.recorded += 1;
        clock.last = now;
        if clock.recorded < 3 {
            self.active = Some(clock);
        } else if let Some(mut values) = clock
            .owner
            .active
            .as_ref()
            .and_then(|owner| owner.lock().ok())
        {
            if values.passes[clock.pass].is_some() {
                values.invalid = true;
            } else {
                values.passes[clock.pass] = Some(clock.values);
            }
        }
    }
}

#[cfg(test)]
#[path = "authority_observation_tests.rs"]
mod tests;

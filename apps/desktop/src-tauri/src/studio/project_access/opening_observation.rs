//! One successful desktop open emits fixed numeric QA data; all other callers are inert.
#[cfg(any(test, feature = "isolated-release-qa"))]
use super::font_observation::FontValues;
use super::FontObservation;
use crate::studio::authority_observation::AuthorityObservation;
#[cfg(any(test, feature = "isolated-release-qa"))]
use std::time::Instant;

pub(crate) struct OpeningObservation {
    #[cfg(any(test, feature = "isolated-release-qa"))]
    active: Option<Active>,
}

#[cfg(any(test, feature = "isolated-release-qa"))]
struct Active {
    last: Instant,
    values: [f64; 7],
    recorded: usize,
    fonts: Option<FontValues>,
    authority: Option<AuthorityObservation>,
}

impl OpeningObservation {
    pub(crate) fn inert() -> Self {
        Self {
            #[cfg(any(test, feature = "isolated-release-qa"))]
            active: None,
        }
    }

    pub(crate) fn begin() -> Self {
        #[cfg(feature = "isolated-release-qa")]
        if crate::qa::isolated() {
            return Self::observed(Instant::now());
        }
        Self::inert()
    }

    pub(crate) fn mark(&mut self) {
        #[cfg(any(test, feature = "isolated-release-qa"))]
        if self.active.is_some() {
            self.mark_at(Instant::now());
        }
    }

    pub(crate) fn authority(&mut self) -> AuthorityObservation {
        #[cfg(any(test, feature = "isolated-release-qa"))]
        if let Some(active) = &mut self.active {
            return active
                .authority
                .get_or_insert_with(AuthorityObservation::observed)
                .clone();
        }
        AuthorityObservation::inert()
    }

    pub(crate) fn admission_finished(&self) {
        #[cfg(any(test, feature = "isolated-release-qa"))]
        if let Some(active) = &self.active {
            if let Some(authority) = &active.authority {
                authority.admission_finished(active.last.elapsed().as_secs_f64() * 1000.0);
            }
        }
    }

    pub(crate) fn fonts(&self) -> FontObservation {
        #[cfg(any(test, feature = "isolated-release-qa"))]
        {
            FontObservation::new(self.active.is_some())
        }
        #[cfg(not(any(test, feature = "isolated-release-qa")))]
        {
            FontObservation::inert()
        }
    }

    pub(crate) fn set_fonts(&mut self, fonts: FontObservation) {
        #[cfg(any(test, feature = "isolated-release-qa"))]
        if let Some(active) = &mut self.active {
            active.fonts = fonts.values();
        }
        #[cfg(not(any(test, feature = "isolated-release-qa")))]
        let _ = fonts;
    }

    pub(crate) fn emit(self) {
        #[cfg(feature = "isolated-release-qa")]
        if self.active.is_some() {
            if let Some(value) = self.complete_at(Instant::now()) {
                use std::io::Write;
                let _ = writeln!(std::io::stderr().lock(), "EXEC_CANVAS_NATIVE_OPEN {value}");
            }
        }
    }

    #[cfg(any(test, feature = "isolated-release-qa"))]
    fn observed(started: Instant) -> Self {
        Self {
            active: Some(Active {
                last: started,
                values: [0.0; 7],
                recorded: 0,
                fonts: None,
                authority: None,
            }),
        }
    }

    #[cfg(any(test, feature = "isolated-release-qa"))]
    fn mark_at(&mut self, now: Instant) {
        let Some(active) = &mut self.active else {
            return;
        };
        let Some(duration) = now.checked_duration_since(active.last) else {
            self.active = None;
            return;
        };
        let elapsed = duration.as_secs_f64() * 1000.0;
        if active.recorded >= 7 || !elapsed.is_finite() {
            self.active = None;
            return;
        }
        active.values[active.recorded] = elapsed;
        active.recorded += 1;
        active.last = now;
    }

    #[cfg(any(test, feature = "isolated-release-qa"))]
    fn complete_at(mut self, now: Instant) -> Option<serde_json::Value> {
        self.mark_at(now);
        let active = self.active.filter(|active| active.recorded == 7)?;
        let [admission, files, fonts, reauthorize, host, reply, final_authority] = active.values;
        let mut value = serde_json::json!({
            "admissionAuthorityMs":admission,"localFilesMs":files,"fontInstallMs":fonts,
            "admitReauthorizeMs":reauthorize,"hostCallMs":host,"replyFinalizeMs":reply,
            "finalAuthorityMs":final_authority
        });
        if let Some(fonts) = active.fonts {
            value["fonts"] = serde_json::to_value(fonts).ok()?;
        }
        if let Some(authority) = active.authority {
            value["authority"] = authority.values()?;
        }
        Some(value)
    }
}

#[cfg(test)]
#[path = "opening_observation_tests.rs"]
mod tests;

//! Fixed invocation-local timings; inactive observers never read a clock.
#[cfg(any(test, feature = "isolated-release-qa"))]
use std::time::Instant;

#[cfg(any(test, feature = "isolated-release-qa"))]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct FontValues {
    pub(super) installed_reuse: bool,
    pub(super) host_ensure_ms: f64,
    pub(super) font_get_ms: f64,
    pub(super) manifest_install_ms: f64,
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    #[serde(skip_serializing_if = "Option::is_none")]
    scan: Option<crate::studio::fonts::FontScan>,
}

pub(crate) struct FontObservation {
    #[cfg(any(test, feature = "isolated-release-qa"))]
    active: bool,
    #[cfg(any(test, feature = "isolated-release-qa"))]
    values: [f64; 3],
    #[cfg(any(test, feature = "isolated-release-qa"))]
    recorded: u8,
    #[cfg(any(test, feature = "isolated-release-qa"))]
    reused: bool,
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    scan: Option<crate::studio::fonts::FontScan>,
}

pub(crate) struct FontTimer {
    #[cfg(any(test, feature = "isolated-release-qa"))]
    started: Option<Instant>,
}

impl FontTimer {
    pub(crate) fn elapsed(self) -> Option<f64> {
        #[cfg(any(test, feature = "isolated-release-qa"))]
        if let Some(started) = self.started {
            return Some(started.elapsed().as_secs_f64() * 1000.0);
        }
        None
    }
}

impl FontObservation {
    pub(super) fn new(active: bool) -> Self {
        #[cfg(not(any(test, feature = "isolated-release-qa")))]
        let _ = active;
        Self {
            #[cfg(any(test, feature = "isolated-release-qa"))]
            active,
            #[cfg(any(test, feature = "isolated-release-qa"))]
            values: [0.0; 3],
            #[cfg(any(test, feature = "isolated-release-qa"))]
            recorded: 0,
            #[cfg(any(test, feature = "isolated-release-qa"))]
            reused: false,
            #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
            scan: None,
        }
    }

    pub(crate) fn inert() -> Self {
        Self::new(false)
    }

    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    pub(crate) fn scan_enabled(&self) -> bool {
        self.active
    }

    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    pub(crate) fn scan_finished(&mut self, scan: Option<crate::studio::fonts::FontScan>) {
        if self.active {
            self.scan = scan;
        }
    }

    pub(crate) fn timer(&self) -> FontTimer {
        FontTimer {
            #[cfg(any(test, feature = "isolated-release-qa"))]
            started: self.active.then(Instant::now),
        }
    }

    pub(crate) fn host_finished(&mut self, elapsed: Option<f64>) {
        self.record(0, elapsed);
    }
    pub(crate) fn font_finished(&mut self, elapsed: Option<f64>) {
        self.record(1, elapsed);
    }
    pub(crate) fn manifest_finished(&mut self, elapsed: Option<f64>) {
        self.record(2, elapsed);
    }
    fn record(&mut self, index: usize, elapsed: Option<f64>) {
        #[cfg(any(test, feature = "isolated-release-qa"))]
        if self.active {
            if let Some(value) = elapsed.filter(|value| value.is_finite() && *value >= 0.0) {
                self.values[index] = value;
                self.recorded |= 1 << index;
            } else {
                self.active = false;
            }
        }
        #[cfg(not(any(test, feature = "isolated-release-qa")))]
        let _ = (index, elapsed);
    }
    pub(crate) fn reused(&mut self) {
        #[cfg(any(test, feature = "isolated-release-qa"))]
        if self.active {
            self.reused = true;
            self.values = [0.0; 3];
            self.recorded = 7;
            #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
            {
                self.scan = None;
            }
        }
    }

    #[cfg(any(test, feature = "isolated-release-qa"))]
    pub(super) fn values(&self) -> Option<FontValues> {
        (self.active && self.recorded == 7).then_some(FontValues {
            installed_reuse: self.reused,
            host_ensure_ms: self.values[0],
            font_get_ms: self.values[1],
            manifest_install_ms: self.values[2],
            #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
            scan: self.scan.clone(),
        })
    }

    #[cfg(all(test, target_os = "macos"))]
    pub(crate) fn scan_json(&self) -> Option<serde_json::Value> {
        self.scan
            .as_ref()
            .and_then(|scan| serde_json::to_value(scan).ok())
    }

    #[cfg(test)]
    pub(crate) fn observed() -> Self {
        Self::new(true)
    }

    #[cfg(test)]
    pub(crate) fn preparation(&self) -> Option<[f64; 2]> {
        (self.active && self.recorded & 3 == 3).then_some([self.values[0], self.values[1]])
    }
}

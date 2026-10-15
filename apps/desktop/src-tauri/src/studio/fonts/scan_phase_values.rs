//! Fixed numeric names and serialization for the existing scanner profile.
use serde_json::{json, Map, Value};

const PHASE_NAMES: [&str; 8] = [
    "collection",
    "sourceRead",
    "metadata",
    "normalize",
    "cacheKey",
    "cacheCreate",
    "cacheVerify",
    "catalog",
];
const COUNTER_NAMES: [&str; 13] = [
    "sourceAttempts",
    "sourceBytes",
    "sourceParseCalls",
    "acceptedFaces",
    "acceptedSourceParseCalls",
    "normalizedOutputParseCalls",
    "duplicateStyles",
    "normalizedBytes",
    "createdFaces",
    "createdBytes",
    "existingFaces",
    "verifiedBytes",
    "checksumBytes",
];

impl super::Profile {
    #[cfg(test)]
    pub(in crate::studio::fonts) fn json(&self) -> Value {
        self.try_json()
            .expect("fixed numeric scanner samples must serialize")
    }
    pub(in crate::studio::fonts) fn try_json(&self) -> Option<Value> {
        if !self.valid || self.active_timer.is_some() {
            return None;
        }
        let timings = PHASE_NAMES
            .iter()
            .zip(&self.phases)
            .map(|(name, sample)| Some(((*name).to_owned(), serde_json::to_value(sample).ok()?)))
            .collect::<Option<Map<_, _>>>()?;
        let counts = COUNTER_NAMES
            .iter()
            .zip(self.counters)
            .map(|(name, value)| ((*name).to_owned(), json!(value)))
            .collect::<Map<_, _>>();
        let wall_ns = self
            .phases
            .iter()
            .try_fold(0_u64, |sum, sample| sum.checked_add(sample.wall_ns))?;
        let cpu_ns = self
            .phases
            .iter()
            .try_fold(0_u64, |sum, sample| sum.checked_add(sample.thread_cpu_ns?));
        Some(json!({ "timings":timings,"counts":counts,
            "phaseWallNs":wall_ns,"phaseThreadCpuNs":cpu_ns }))
    }
}

//! Small fixed counters. Raw errors and credentials never enter health copy.
use serde::Serialize;

pub const FAILURE_THRESHOLD: u8 = 3;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(usize)]
pub enum HealthLane {
    Pass,
    Start0,
    Start1,
    Start2,
    Stop,
    Reminder,
    Health,
    Archive,
    Scheduler,
    Notifications,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HealthFailure {
    Read,
    Write,
    Panic,
    ThreadStart,
}
impl HealthFailure {
    pub fn issue(self) -> &'static str {
        match self {
            Self::Read => "Exec could not read saved Loop work.",
            Self::Write => "Exec could not save Loop work.",
            Self::Panic => "A Loop engine task stopped unexpectedly.",
            Self::ThreadStart => "A Loop engine task could not start.",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthSnapshot {
    pub healthy: bool,
    pub failure: Option<HealthFailure>,
    pub since_ms: Option<i64>,
    pub consecutive: [u8; 10],
}

#[derive(Default)]
pub struct RuntimeHealth {
    consecutive: [u8; 10],
    failures: [Option<HealthFailure>; 10],
    since_ms: Option<i64>,
}
impl RuntimeHealth {
    /// Call once per whole lane pass, after collecting every query/write result.
    /// Three failed queries in one pass are one failure, never three passes.
    pub fn record(
        &mut self,
        lane: HealthLane,
        outcome: Result<(), HealthFailure>,
        now_ms: i64,
    ) -> HealthSnapshot {
        let index = lane as usize;
        match outcome {
            Ok(()) => {
                self.consecutive[index] = 0;
                self.failures[index] = None;
            }
            Err(failure) => {
                self.consecutive[index] = self.consecutive[index]
                    .saturating_add(1)
                    .min(FAILURE_THRESHOLD);
                self.failures[index] = Some(failure);
            }
        }
        let failure = self
            .consecutive
            .iter()
            .enumerate()
            .find_map(|(index, count)| {
                (*count >= FAILURE_THRESHOLD)
                    .then_some(self.failures[index])
                    .flatten()
            });
        if failure.is_some() {
            self.since_ms.get_or_insert(now_ms);
        } else {
            self.since_ms = None;
        }
        HealthSnapshot {
            healthy: failure.is_none(),
            failure,
            since_ms: self.since_ms,
            consecutive: self.consecutive,
        }
    }
}

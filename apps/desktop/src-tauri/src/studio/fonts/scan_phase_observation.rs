//! Fixed numeric scanner diagnostics; this module is absent from ordinary builds.
#![cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]

use std::cell::RefCell;
use std::time::Instant;

use serde::Serialize;
#[path = "scan_phase_values.rs"]
mod values;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Phase {
    Collection,
    SourceRead,
    Metadata,
    Normalize,
    CacheKey,
    CacheCreate,
    CacheVerify,
    Catalog,
}

#[derive(Clone, Copy)]
pub(super) enum Counter {
    SourceAttempts,
    SourceBytes,
    SourceParseCalls,
    AcceptedFaces,
    AcceptedSourceParseCalls,
    NormalizedOutputParseCalls,
    DuplicateStyles,
    NormalizedBytes,
    CreatedFaces,
    CreatedBytes,
    ExistingFaces,
    VerifiedBytes,
    ChecksumBytes,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct Sample {
    calls: u64,
    wall_ns: u64,
    thread_cpu_ns: Option<u64>,
}
impl Default for Sample {
    fn default() -> Self {
        Self {
            calls: 0,
            wall_ns: 0,
            thread_cpu_ns: Some(0),
        }
    }
}

pub(super) struct Profile {
    phases: [Sample; 8],
    counters: [u64; 13],
    active_timer: Option<Phase>,
    valid: bool,
    #[cfg(test)]
    strict: bool,
}
impl Default for Profile {
    fn default() -> Self {
        Self {
            phases: [Sample::default(); 8],
            counters: [0; 13],
            active_timer: None,
            valid: true,
            #[cfg(test)]
            strict: false,
        }
    }
}
thread_local! {
    static ACTIVE: RefCell<Option<Profile>> = const { RefCell::new(None) };
}

struct Scope;
impl Drop for Scope {
    fn drop(&mut self) {
        let _ = ACTIVE.try_with(|slot| {
            if let Ok(mut slot) = slot.try_borrow_mut() {
                *slot = None;
            }
        });
    }
}

#[cfg(test)]
pub(super) fn observe<T>(operation: impl FnOnce() -> T) -> (T, Profile) {
    ACTIVE.with(|slot| {
        let mut slot = slot.borrow_mut();
        assert!(slot.is_none(), "scanner observations cannot nest");
        *slot = Some(Profile {
            strict: true,
            ..Profile::default()
        });
    });
    let _scope = Scope;
    let result = operation();
    let profile = ACTIVE.with(|slot| {
        let mut slot = slot.borrow_mut();
        assert!(
            slot.as_ref()
                .is_some_and(|profile| profile.active_timer.is_none()),
            "scanner timers must settle before their observation"
        );
        slot.take().expect("scanner observation must remain owned")
    });
    (result, profile)
}

pub(super) fn observe_qa<T>(operation: impl FnOnce() -> T) -> (T, Option<Profile>) {
    let active = ACTIVE
        .try_with(|slot| {
            let Ok(mut slot) = slot.try_borrow_mut() else {
                return false;
            };
            if let Some(profile) = slot.as_mut() {
                #[cfg(test)]
                {
                    profile.strict = false;
                }
                profile.valid = false;
                return false;
            }
            *slot = Some(Profile::default());
            true
        })
        .unwrap_or(false);
    if !active {
        return (operation(), None);
    }
    let _scope = Scope;
    let result = operation();
    let profile = ACTIVE
        .try_with(|slot| slot.try_borrow_mut().ok()?.take())
        .ok()
        .flatten()
        .filter(|profile| profile.valid && profile.active_timer.is_none());
    (result, profile)
}

pub(super) fn record(counter: Counter, amount: u64) {
    let _ = ACTIVE.try_with(|slot| {
        let Ok(mut slot) = slot.try_borrow_mut() else {
            return;
        };
        if let Some(profile) = slot.as_mut().filter(|profile| profile.valid) {
            if let Some(total) = profile.counters[counter as usize].checked_add(amount) {
                profile.counters[counter as usize] = total;
            } else {
                profile.refuse("scanner work must remain bounded");
            }
        }
    });
}
pub(super) fn count(counter: Counter) -> u64 {
    ACTIVE
        .try_with(|slot| {
            slot.try_borrow().ok().and_then(|slot| {
                slot.as_ref()
                    .map(|profile| profile.counters[counter as usize])
            })
        })
        .ok()
        .flatten()
        .unwrap_or(0)
}

pub(super) struct Timer {
    phase: Phase,
    started: Option<(Instant, Option<u64>)>,
}
impl Timer {
    pub(super) fn begin(phase: Phase) -> Self {
        let active = ACTIVE
            .try_with(|slot| {
                let Ok(mut slot) = slot.try_borrow_mut() else {
                    return false;
                };
                let Some(profile) = slot.as_mut() else {
                    return false;
                };
                if !profile.valid {
                    return false;
                }
                if profile.active_timer.is_some() {
                    profile.refuse("scanner phases cannot overlap");
                    return false;
                }
                profile.active_timer = Some(phase);
                true
            })
            .unwrap_or(false);
        Self {
            phase,
            started: active.then(|| (Instant::now(), thread_cpu_ns())),
        }
    }
}
impl Drop for Timer {
    fn drop(&mut self) {
        let Some((started, cpu_started)) = self.started else {
            return;
        };
        let cpu_ns = thread_cpu_ns()
            .zip(cpu_started)
            .and_then(|(end, begin)| end.checked_sub(begin));
        let wall_ns = u64::try_from(started.elapsed().as_nanos()).ok();
        let _ = ACTIVE.try_with(|slot| {
            let Ok(mut slot) = slot.try_borrow_mut() else {
                return;
            };
            let Some(profile) = slot.as_mut() else {
                return;
            };
            profile.active_timer = None;
            if !profile.valid {
                return;
            }
            let sample = &mut profile.phases[self.phase as usize];
            let totals = sample
                .calls
                .checked_add(1)
                .zip(wall_ns.and_then(|ns| sample.wall_ns.checked_add(ns)));
            let Some((calls, wall_ns)) = totals else {
                profile.refuse("scanner phase duration must remain bounded");
                return;
            };
            sample.calls = calls;
            sample.wall_ns = wall_ns;
            sample.thread_cpu_ns = sample
                .thread_cpu_ns
                .zip(cpu_ns)
                .and_then(|(total, elapsed)| total.checked_add(elapsed));
        });
    }
}

impl Profile {
    fn refuse(&mut self, message: &str) {
        #[cfg(test)]
        assert!(!self.strict, "{message}");
        #[cfg(not(test))]
        let _ = message;
        self.valid = false;
    }
}

pub(super) fn thread_cpu_ns() -> Option<u64> {
    let mut time = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // This reads only the current scanner thread's CPU clock into initialized storage.
    let status = unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut time) };
    if status != 0 || time.tv_nsec < 0 || time.tv_nsec >= 1_000_000_000 {
        return None;
    }
    u64::try_from(time.tv_sec)
        .ok()?
        .checked_mul(1_000_000_000)?
        .checked_add(u64::try_from(time.tv_nsec).ok()?)
}

#[cfg(test)]
#[path = "cold_open_font_tests.rs"]
mod cold_open_tests;

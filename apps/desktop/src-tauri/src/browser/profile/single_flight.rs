//! At most one run of a piece of work per key; callers that arrive while it
//! runs wait for it and share its result instead of queueing a second run.
//!
//! ```text
//!   call(key) ─▶ running for key? ─ no ─▶ run ─▶ publish result ─▶ return it
//!                         │ yes
//!                         └──────────────▶ wait for that run ─▶ return its result
//! ```
//!
//! The run is removed from the table before its result is published, so a
//! call that arrives after it finished starts fresh rather than reading an
//! old result. A run that panics still publishes (an error), so no caller is
//! ever left waiting on it.

use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};

const INTERRUPTED: &str = "Sync did not finish. Try again.";

type Outcome<V> = Result<V, String>;

struct Flight<V> {
    outcome: Mutex<Option<Outcome<V>>>,
    done: Condvar,
}

pub(crate) struct SingleFlight<V> {
    running: Mutex<HashMap<String, Arc<Flight<V>>>>,
}

impl<V> Default for SingleFlight<V> {
    fn default() -> Self {
        Self {
            running: Mutex::new(HashMap::new()),
        }
    }
}

impl<V: Clone> SingleFlight<V> {
    /// Run `work` for `key`, or share the result of the run already going.
    /// Blocks, so call it from a worker thread.
    pub(crate) fn run(&self, key: &str, work: impl FnOnce() -> Outcome<V>) -> Outcome<V> {
        let (flight, leads) = {
            let mut running = lock(&self.running);
            match running.get(key) {
                Some(flight) => (flight.clone(), false),
                None => {
                    let flight = Arc::new(Flight {
                        outcome: Mutex::new(None),
                        done: Condvar::new(),
                    });
                    running.insert(key.to_owned(), flight.clone());
                    (flight, true)
                }
            }
        };
        if !leads {
            let outcome = flight
                .done
                .wait_while(lock(&flight.outcome), |outcome| outcome.is_none())
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            return outcome
                .clone()
                .unwrap_or_else(|| Err(INTERRUPTED.to_owned()));
        }
        let mut lead = Lead {
            owner: self,
            key,
            flight,
            outcome: None,
        };
        let outcome = work();
        lead.outcome = Some(outcome.clone());
        outcome
    }
}

/// The running call's duty to finish the run, whatever happens to `work`.
struct Lead<'a, V> {
    owner: &'a SingleFlight<V>,
    key: &'a str,
    flight: Arc<Flight<V>>,
    outcome: Option<Outcome<V>>,
}

impl<V> Drop for Lead<'_, V> {
    fn drop(&mut self) {
        lock(&self.owner.running).remove(self.key);
        let outcome = self
            .outcome
            .take()
            .unwrap_or_else(|| Err(INTERRUPTED.to_owned()));
        *lock(&self.flight.outcome) = Some(outcome);
        self.flight.done.notify_all();
    }
}

/// These locks guard plain data and are never held across `work`, so a
/// poisoned one is recovered rather than wedging every later call.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc::channel;
    use std::time::{Duration, Instant};

    /// Wait until `waiters` callers are waiting on the run for `key`: each
    /// holds the run, beside the table and the running call.
    fn wait_for_waiters(flights: &SingleFlight<u32>, key: &str, waiters: usize) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while lock(&flights.running).get(key).map(Arc::strong_count) != Some(waiters + 2) {
            assert!(Instant::now() < deadline, "the waiters never arrived");
            std::thread::yield_now();
        }
    }

    #[test]
    fn calls_during_a_run_share_it_and_later_calls_run_again() {
        let flights = Arc::new(SingleFlight::<u32>::default());
        let runs = Arc::new(AtomicUsize::new(0));
        let (started, wait_started) = channel();
        let (release, wait_release) = channel::<()>();

        let leader = {
            let (flights, runs) = (flights.clone(), runs.clone());
            std::thread::spawn(move || {
                flights.run("p", || {
                    runs.fetch_add(1, Ordering::SeqCst);
                    started.send(()).unwrap();
                    wait_release.recv().unwrap();
                    Ok(7)
                })
            })
        };
        wait_started.recv().unwrap();
        let joiners: Vec<_> = (0..4)
            .map(|_| {
                let (flights, runs) = (flights.clone(), runs.clone());
                std::thread::spawn(move || {
                    flights.run("p", || {
                        runs.fetch_add(1, Ordering::SeqCst);
                        Ok(0)
                    })
                })
            })
            .collect();
        wait_for_waiters(&flights, "p", 4);
        release.send(()).unwrap();

        assert_eq!(leader.join().unwrap(), Ok(7));
        for joiner in joiners {
            assert_eq!(joiner.join().unwrap(), Ok(7));
        }
        assert_eq!(runs.load(Ordering::SeqCst), 1);
        assert_eq!(
            flights.run("p", || Ok(8)),
            Ok(8),
            "a finished run is not reused"
        );
        assert_eq!(flights.run("q", || Err("no".into())), Err("no".to_owned()));
    }

    #[test]
    fn a_run_that_panics_releases_its_waiters_and_its_key() {
        let flights = Arc::new(SingleFlight::<u32>::default());
        let (started, wait_started) = channel();
        let (release, wait_release) = channel::<()>();
        let leader = {
            let flights = flights.clone();
            std::thread::spawn(move || {
                flights.run("p", || {
                    started.send(()).unwrap();
                    wait_release.recv().unwrap();
                    panic!("the work failed");
                })
            })
        };
        wait_started.recv().unwrap();
        let joiner = {
            let flights = flights.clone();
            std::thread::spawn(move || flights.run("p", || Ok(0)))
        };
        wait_for_waiters(&flights, "p", 1);
        release.send(()).unwrap();

        assert!(leader.join().is_err());
        assert_eq!(joiner.join().unwrap(), Err(INTERRUPTED.to_owned()));
        assert_eq!(flights.run("p", || Ok(1)), Ok(1));
    }
}

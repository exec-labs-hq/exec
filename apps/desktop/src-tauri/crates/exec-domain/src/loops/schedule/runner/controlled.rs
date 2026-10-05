//! An owned scheduler never aborts an in-flight pass or hides its blocking writer.
use super::{now_ms, LoopScheduleHost, Pass, SLEEP_THRESHOLD, TICK};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll, Waker};
use std::time::{Duration, Instant};
use tokio::sync::watch;
use tokio::task::JoinHandle;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ScheduleShutdown {
    pub joined: usize,
    pub pending: usize,
    pub panicked: usize,
}
pub trait SchedulePassObserver: Send + Sync {
    fn record(&self, name: &'static str, outcome: super::super::PassOutcome, at_ms: i64);
}

pub struct ScheduleControl {
    stop: watch::Sender<bool>,
    tasks: Vec<JoinHandle<()>>,
    joined: usize,
    panicked: usize,
}
impl ScheduleControl {
    pub fn request_stop(&self) {
        self.stop.send_replace(true);
    }
    /// Run on the ordinary daemon drain thread while its Tokio runtime lives.
    /// Finished handles are polled once; a slow in-flight pass stays pending.
    pub fn join(&mut self, grace: Duration) -> ScheduleShutdown {
        self.request_stop();
        let deadline = Instant::now() + grace.min(Duration::from_secs(5));
        loop {
            let mut index = 0;
            while index < self.tasks.len() {
                if self.tasks[index].is_finished() {
                    let mut task = self.tasks.swap_remove(index);
                    match Pin::new(&mut task).poll(&mut Context::from_waker(Waker::noop())) {
                        Poll::Ready(result) => {
                            self.joined += 1;
                            if result.is_err() {
                                self.panicked += 1;
                            }
                        }
                        Poll::Pending => {
                            self.tasks.push(task);
                            index += 1;
                        }
                    }
                } else {
                    index += 1;
                }
            }
            if self.tasks.is_empty() || Instant::now() >= deadline {
                break;
            }
            std::thread::sleep(
                Duration::from_millis(5).min(deadline.saturating_duration_since(Instant::now())),
            );
        }
        ScheduleShutdown {
            joined: self.joined,
            pending: self.tasks.len(),
            panicked: self.panicked,
        }
    }
}
impl Drop for ScheduleControl {
    fn drop(&mut self) {
        self.request_stop();
    }
}

pub fn start_controlled(host: Arc<LoopScheduleHost>) -> ScheduleControl {
    start_controlled_observed(host, None)
}
pub fn start_controlled_observed(
    host: Arc<LoopScheduleHost>,
    observer: Option<Arc<dyn SchedulePassObserver>>,
) -> ScheduleControl {
    let (stop, receiver) = watch::channel(false);
    let scheduler: Pass = |host, user| {
        Box::pin(async move {
            super::super::scheduler::scheduler_pass(
                &host.runtime,
                host.events.as_ref(),
                &host.store,
                &user,
            )
            .await
        })
    };
    let notifications: Pass = |host, user| {
        Box::pin(async move {
            super::super::notifications::notification_pass(
                host.notifications.as_ref(),
                &host.store,
                &user,
            )
            .await
        })
    };
    let tasks = vec![
        spawn(
            host.clone(),
            "scheduler",
            scheduler,
            receiver.clone(),
            observer.clone(),
        ),
        spawn(host, "notifications", notifications, receiver, observer),
    ];
    ScheduleControl {
        stop,
        tasks,
        joined: 0,
        panicked: 0,
    }
}
fn spawn(
    host: Arc<LoopScheduleHost>,
    name: &'static str,
    pass: Pass,
    mut stop: watch::Receiver<bool>,
    observer: Option<Arc<dyn SchedulePassObserver>>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut last = Instant::now();
        while !*stop.borrow() {
            tokio::select! {
                _=stop.changed()=>{if *stop.borrow() {break;}},
                _=tokio::time::sleep(TICK)=>{},
                _=host.runtime.wait_for_wake()=>{},
            }
            if *stop.borrow() {
                break;
            }
            let elapsed = last.elapsed();
            last = Instant::now();
            if elapsed > TICK + SLEEP_THRESHOLD {
                host.runtime.observed_downtime(now_ms());
            }
            let Some(user) = host.current_user.current_user_id() else {
                continue;
            };
            if *stop.borrow() {
                break;
            }
            // Await the entire pass normally. Aborting this future would detach
            // spawn_blocking writers and make completion impossible to prove.
            let outcome = tokio::spawn(pass(host.clone(), user))
                .await
                .unwrap_or(Err("pass_panicked"));
            let now = now_ms();
            host.runtime.record(name, outcome, now);
            if let Some(observer) = observer.as_ref() {
                observer.record(name, outcome, now);
            }
        }
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn controlled_scheduler_waits_for_the_in_flight_blocking_pass_without_aborting_it() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let (stop, mut receiver) = watch::channel(false);
        let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel(1);
        let (release_tx, release_rx) = std::sync::mpsc::sync_channel(1);
        let task = runtime.spawn(async move {
            tokio::task::spawn_blocking(move || {
                ready_tx.send(()).unwrap();
                let _ = release_rx.recv();
            })
            .await
            .unwrap();
            if !*receiver.borrow() {
                let _ = receiver.changed().await;
            }
        });
        ready_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        let mut owner = ScheduleControl {
            stop,
            tasks: vec![task],
            joined: 0,
            panicked: 0,
        };
        assert_eq!(owner.join(Duration::from_millis(20)).pending, 1);
        release_tx.send(()).unwrap();
        assert_eq!(
            owner.join(Duration::from_secs(1)),
            ScheduleShutdown {
                joined: 1,
                pending: 0,
                panicked: 0
            }
        );
    }
    #[test]
    fn controlled_scheduler_stop_interrupts_the_long_idle_tick() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let (stop, mut receiver) = watch::channel(false);
        let task = runtime.spawn(async move {
            tokio::select! {_=receiver.changed()=>{},_=tokio::time::sleep(TICK)=>{}}
        });
        let mut owner = ScheduleControl {
            stop,
            tasks: vec![task],
            joined: 0,
            panicked: 0,
        };
        assert_eq!(owner.join(Duration::from_secs(1)).pending, 0);
    }
}

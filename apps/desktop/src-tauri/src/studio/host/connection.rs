mod requests;
pub(crate) use requests::RequestTicket;

use std::io::BufReader;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tokio::sync::oneshot;

use super::{
    conflict::LeaseConflict, errors, framing, paths::Launch, pending::Pending, process::Process,
};
use crate::ndjson::{NdjsonWriter, OutboundFrame, WriteAcceptance, WriterLimits};

const ENGINE: &str = "1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c";
pub(crate) type EventSink = Arc<dyn Fn(u64, Value) + Send + Sync>;
type ReadyReceiver = oneshot::Receiver<Result<(), ServiceError>>;

pub(crate) struct Connection {
    pub(crate) generation: u64,
    pub(crate) alive: AtomicBool,
    ready_confirmed: AtomicBool,
    process: Arc<Process>,
    writer: Arc<NdjsonWriter<u8>>,
    pending: Pending,
    ready: Mutex<Option<oneshot::Sender<Result<(), ServiceError>>>>,
    ping: AtomicU64,
    pong: AtomicU64,
}

impl Connection {
    pub(crate) fn spawn(
        launch: Launch,
        generation: u64,
        events: EventSink,
    ) -> Result<(Arc<Self>, ReadyReceiver), ServiceError> {
        Self::spawn_retained(launch, generation, events, |_| {})
    }

    pub(crate) fn spawn_retained(
        launch: Launch,
        generation: u64,
        events: EventSink,
        retain: impl FnOnce(&Arc<Connection>),
    ) -> Result<(Arc<Self>, ReadyReceiver), ServiceError> {
        let (process, stdin, stdout) = Process::spawn(&launch)?;
        let (ready, receiver) = oneshot::channel();
        let connection = Arc::new(Self {
            generation,
            alive: AtomicBool::new(true),
            ready_confirmed: AtomicBool::new(false),
            process,
            writer: NdjsonWriter::spawn(
                stdin,
                WriterLimits {
                    normal_capacity: 128,
                    priority_capacity: 4,
                    log_tag: "studio",
                },
            ),
            pending: Pending::default(),
            ready: Mutex::new(Some(ready)),
            ping: AtomicU64::new(0),
            pong: AtomicU64::new(0),
        });
        retain(&connection);
        let weak = Arc::downgrade(&connection);
        if std::thread::Builder::new()
            .name("studio-stdout".into())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                loop {
                    let frame = framing::read_frame(&mut reader);
                    let Some(connection) = weak.upgrade() else {
                        return;
                    };
                    match frame {
                        Ok(Some(value)) => {
                            if !connection.accept(value, &events) {
                                connection.fail(errors::unavailable());
                                return;
                            }
                        }
                        _ => {
                            connection.fail(errors::unavailable());
                            return;
                        }
                    }
                }
            })
            .is_err()
        {
            connection.fail(errors::unavailable());
            return Err(errors::unavailable());
        }
        Ok((connection, receiver))
    }

    fn accept(&self, value: Value, events: &EventSink) -> bool {
        if !self.alive.load(Ordering::Acquire) {
            return false;
        }
        let ready_pending = self
            .ready
            .lock()
            .map(|ready| ready.is_some())
            .unwrap_or(true);
        if ready_pending {
            let valid = value.get("t").and_then(Value::as_str) == Some("ready")
                && value.get("v").and_then(Value::as_u64) == Some(1)
                && value.get("engine").and_then(Value::as_str) == Some(ENGINE)
                && value.get("pid").and_then(Value::as_u64) == Some(u64::from(self.process.pid));
            self.ready_confirmed.store(valid, Ordering::Release);
            if let Some(sender) = self.ready.lock().ok().and_then(|mut ready| ready.take()) {
                let _ = sender.send(if valid {
                    Ok(())
                } else {
                    Err(errors::unavailable())
                });
            }
            return valid;
        }
        match value.get("t").and_then(Value::as_str) {
            Some("res") => {
                let Some(id) = value.get("id").and_then(Value::as_u64) else {
                    return false;
                };
                match value.get("ok").and_then(Value::as_bool) {
                    Some(true) => self
                        .pending
                        .settle(id, value.get("value").cloned().ok_or_else(errors::invalid)),
                    Some(false) => {
                        let error = value.get("error").unwrap_or(&Value::Null);
                        // The canonical error is identical either way; only a fully validated busy
                        // detail adds private context beside it, through the same single map.
                        match LeaseConflict::from_response(error) {
                            Some(conflict) => {
                                self.pending
                                    .settle_conflict(id, errors::response(error), conflict)
                            }
                            None => self.pending.settle(id, Err(errors::response(error))),
                        }
                    }
                    None => return false,
                }
            }
            Some("evt")
                if value.get("name").is_some_and(Value::is_string)
                    && value.get("data").is_some() =>
            {
                if value.get("name").and_then(Value::as_str) == Some("heap")
                    && value
                        .pointer("/data/rssMb")
                        .and_then(Value::as_f64)
                        .is_some_and(|rss| rss > 3072.0)
                {
                    self.fail(errors::unavailable());
                    return false;
                }
                events(self.generation, value);
            }
            Some("pong") => {
                let Some(nonce) = value.get("n").and_then(Value::as_u64) else {
                    return false;
                };
                if nonce == self.ping.load(Ordering::Acquire) {
                    self.pong.store(nonce, Ordering::Release);
                }
            }
            _ => return false,
        }
        true
    }

    fn send(&self, value: Value, priority: bool) -> Result<WriteAcceptance, ServiceError> {
        let mut line = serde_json::to_string(&value).map_err(|_| errors::invalid())?;
        line.push('\n');
        if line.len() > framing::MAX_LINE_BYTES {
            return Err(errors::too_large());
        }
        let frame = OutboundFrame {
            line,
            label: "studio-frame",
        };
        Ok(if priority {
            self.writer.priority(frame)
        } else {
            self.writer.normal(frame)
        })
    }

    pub(crate) fn is_ready(&self) -> bool {
        self.ready_confirmed.load(Ordering::Acquire) && self.alive.load(Ordering::Acquire)
    }

    pub(crate) fn has_exited(&self) -> bool {
        self.process.has_exited()
    }

    pub(crate) async fn wait_for_exit(&self, duration: Duration) -> bool {
        self.process.wait(duration).await;
        self.process.has_exited()
    }

    pub(crate) fn ping(&self) -> bool {
        if self.writer.is_unhealthy() || self.writer.stalled(Instant::now(), Duration::from_secs(5))
        {
            self.fail(errors::unavailable());
            return false;
        }
        let previous = self.ping.fetch_add(1, Ordering::AcqRel);
        let answered = previous == self.pong.load(Ordering::Acquire);
        if matches!(
            self.send(json!({"t":"ping", "n":previous + 1}), true),
            Err(_) | Ok(WriteAcceptance::Rejected)
        ) {
            self.fail(errors::unavailable());
            return false;
        }
        answered
    }

    pub(crate) fn fail(&self, error: ServiceError) {
        if self.alive.swap(false, Ordering::AcqRel) {
            self.pending.fail_all(error.clone());
            if let Some(sender) = self.ready.lock().ok().and_then(|mut ready| ready.take()) {
                let _ = sender.send(Err(error));
            }
            self.process.stop(Instant::now());
            self.writer.begin_close();
        }
    }

    pub(crate) async fn shutdown(&self, duration: Duration) {
        let started = Instant::now();
        self.alive.store(false, Ordering::Release);
        self.pending.fail_all(errors::unavailable());
        let _ = self.send(json!({"t":"shutdown"}), true);
        self.writer.begin_close();
        self.process
            .stop(started + duration.saturating_sub(Duration::from_millis(100)));
        self.process.wait(duration).await;
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.process.stop(Instant::now());
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod conflict_tests;

#[cfg(test)]
mod console_baseline_tests;

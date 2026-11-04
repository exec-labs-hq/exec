//! An in-process protocol peer for startup and cleanup regressions, with no child process.
use super::*;
use std::sync::atomic::AtomicUsize;

struct Observer;
impl EventObserver for Observer {
    fn observe(&self, _: HarnessEventEnvelope) -> Result<(), ObserveError> {
        Ok(())
    }
    fn reject(&self, _: String) {}
    fn quarantine(
        &self,
        _: &str,
        _: Option<&str>,
        _: crate::store::ledger::QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        Ok(())
    }
    fn fail_turn(
        &self,
        _: &str,
        _: Option<&str>,
        _: crate::store::ledger::QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        Ok(())
    }
    fn begin_reconcile_turn(&self, _: &str, _: &str) -> Result<bool, ObserveError> {
        Ok(false)
    }
    fn finish_reconcile_turn(
        &self,
        _: &str,
        _: &str,
        _: bool,
        _: crate::store::ledger::QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        Ok(())
    }
    fn disconnected(&self) {}
    fn epoch_failed(&self, _: Vec<(String, String)>, _: &'static str) {}
    fn content_request(
        &self,
        _: protocol::HarnessContentRequest,
    ) -> Result<protocol::HarnessContentResponse, HarnessFailure> {
        panic!("unexpected content request")
    }
}

#[cfg(test)]
pub(crate) fn scripted_ready_bridge(
    ready: protocol::SessionReadyResult,
) -> (Arc<HarnessHostBridge>, Arc<AtomicUsize>) {
    let session = ready.binding.session_id.clone();
    let reused = ready.reused;
    let generation = ready.binding.binding_generation;
    let result = scripted_response_bridge(vec![
        Ok(HarnessResponse::SessionReadyResult(ready)),
        Ok(HarnessResponse::AcknowledgedResult(
            protocol::AcknowledgedResult {
                op: "acknowledged".into(),
                session_id: Some(session.clone()),
            },
        )),
    ]);
    if reused {
        result
            .0
            .shared
            .observe_binding_generation(&session, generation);
    }
    result
}

#[cfg(test)]
pub(crate) fn scripted_response_bridge(
    responses: Vec<Result<HarnessResponse, HarnessFailure>>,
) -> (Arc<HarnessHostBridge>, Arc<AtomicUsize>) {
    let (bridge, count, _) = scripted_recording_bridge(responses);
    (bridge, count)
}

pub(crate) type ScriptedRequestLog = Arc<Mutex<Vec<(String, String)>>>;
/// Effort of each recorded `session.send`, in order. Never records text or tokens.
pub(crate) type ScriptedSendEfforts = Arc<Mutex<Vec<Option<String>>>>;

struct RecordingWriter {
    bytes: Vec<u8>,
    requests: ScriptedRequestLog,
    efforts: ScriptedSendEfforts,
}
impl Write for RecordingWriter {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.bytes.extend_from_slice(bytes);
        while let Some(end) = self.bytes.iter().position(|b| *b == b'\n') {
            let line: Vec<_> = self.bytes.drain(..=end).collect();
            let frame: serde_json::Value = serde_json::from_slice(&line).unwrap();
            if frame["t"] == "request" {
                if frame["payload"]["op"] == "session.send" {
                    self.efforts
                        .lock()
                        .unwrap()
                        .push(frame["payload"]["effort"].as_str().map(str::to_owned));
                }
                self.requests.lock().unwrap().push((
                    frame["id"].as_str().unwrap().into(),
                    frame["payload"]["op"].as_str().unwrap().into(),
                ));
            }
        }
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

pub(crate) fn scripted_recording_bridge(
    responses: Vec<Result<HarnessResponse, HarnessFailure>>,
) -> (Arc<HarnessHostBridge>, Arc<AtomicUsize>, ScriptedRequestLog) {
    let (bridge, count, log, _) = scripted_recording_bridge_with_efforts(responses);
    (bridge, count, log)
}

pub(crate) fn scripted_recording_bridge_with_efforts(
    responses: Vec<Result<HarnessResponse, HarnessFailure>>,
) -> (
    Arc<HarnessHostBridge>,
    Arc<AtomicUsize>,
    ScriptedRequestLog,
    ScriptedSendEfforts,
) {
    let efforts: ScriptedSendEfforts = Arc::new(Mutex::new(Vec::new()));
    let observer = Arc::new(Observer);
    let log: ScriptedRequestLog = Arc::new(Mutex::new(Vec::new()));
    let writer = HostWriter::spawn(
        RecordingWriter {
            bytes: Vec::new(),
            requests: log.clone(),
            efforts: efforts.clone(),
        },
        WRITER_LIMITS,
    );
    let content_worker = ContentWorker::spawn(observer.clone(), writer.clone());
    let shared = Arc::new(Shared {
        writer,
        pending: Mutex::new(HashMap::new()),
        sequences: Mutex::new(SequenceGuard::new()),
        counters: Mutex::new(BridgeCounters::default()),
        observer,
        child: Mutex::new(None),
        _tracked: Mutex::new(None),
        ready: OnceLock::new(),
        shutting_down: Mutex::new(false),
        terminal: AtomicBool::new(false),
        reader_finished: (Mutex::new(true), Condvar::new()),
        stop: StopWitness::new(),
        next_request_id: Mutex::new(0),
        quarantined_sessions: Mutex::new(HashSet::new()),
        active_turns: Mutex::new(HashMap::new()),
        binding_generations: Mutex::new(HashMap::new()),
        durable_ready: Mutex::new(HashMap::new()),
        content_worker,
        self_ref: OnceLock::new(),
    });
    shared.self_ref.set(Arc::downgrade(&shared)).unwrap();
    let requests = Arc::new(AtomicUsize::new(0));
    let (peer, count) = (shared.clone(), requests.clone());
    let observed = log.clone();
    tokio::spawn(async move {
        for response in responses {
            let pending = tokio::time::timeout(Duration::from_secs(3), async {
                loop {
                    if let Some(id) = peer.pending.lock().unwrap().keys().next().cloned() {
                        if observed.lock().unwrap().iter().any(|(seen, _)| seen == &id) {
                            break id;
                        }
                    }
                    tokio::task::yield_now().await;
                }
            })
            .await;
            let Ok(id) = pending else {
                return;
            };
            count.fetch_add(1, Ordering::SeqCst);
            peer.settle(protocol::HarnessResponseMsg {
                t: "response".into(),
                id,
                ok: response.is_ok(),
                payload: response.as_ref().ok().cloned(),
                error: response.err(),
            });
        }
    });
    (
        Arc::new(HarnessHostBridge { shared }),
        requests,
        log,
        efforts,
    )
}

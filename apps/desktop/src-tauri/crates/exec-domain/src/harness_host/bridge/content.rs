use super::*;

pub(super) struct ContentJob {
    pub(super) id: String,
    pub(super) request: protocol::HarnessContentRequest,
}

pub(super) struct ContentWorker {
    sender: SyncSender<ContentJob>,
    outstanding: Arc<(Mutex<usize>, Condvar)>,
}

impl ContentWorker {
    pub(super) fn spawn(observer: Arc<dyn EventObserver>, writer: Arc<HostWriter>) -> Self {
        let (sender, receiver) = mpsc::sync_channel::<ContentJob>(4);
        let receiver = Arc::new(Mutex::new(receiver));
        let outstanding = Arc::new((Mutex::new(0), Condvar::new()));
        for index in 0..2 {
            let observer = observer.clone();
            let writer = writer.clone();
            let receiver = receiver.clone();
            let outstanding = outstanding.clone();
            let _ = std::thread::Builder::new()
                .name(format!("artifact-finalizer-{index}"))
                .spawn(move || loop {
                    let job = receiver.lock().unwrap_or_else(|e| e.into_inner()).recv();
                    let Ok(job) = job else { return };
                    let _completion = ContentCompletion(outstanding.clone());
                    let response = observer.content_request(job.request);
                    let frame = host::content_response(job.id, response);
                    let _ = writer.priority(OutboundFrame {
                        line: encode(&frame),
                        label: "content.response",
                    });
                });
        }
        Self {
            sender,
            outstanding,
        }
    }

    pub(super) fn submit(&self, job: ContentJob) -> Result<(), Box<ContentJob>> {
        // Count before enqueue so a fast callback cannot finish an uncounted
        // job. EOF runs on the submitting reader after its last admission.
        let mut outstanding = self.outstanding.0.lock().unwrap_or_else(|e| e.into_inner());
        *outstanding += 1;
        let result = self.sender.try_send(job).map_err(|error| match error {
            TrySendError::Full(job) | TrySendError::Disconnected(job) => Box::new(job),
        });
        if result.is_err() {
            *outstanding -= 1;
            self.outstanding.1.notify_all();
        }
        result
    }

    /// No admitted content callback is still running. A poisoned count cannot prove idleness.
    pub(super) fn is_idle(&self) -> bool {
        self.outstanding.0.lock().is_ok_and(|count| *count == 0)
    }

    #[cfg(test)]
    pub(super) fn set_outstanding_for_test(&self, count: usize) {
        *self.outstanding.0.lock().unwrap_or_else(|e| e.into_inner()) = count;
    }

    /// The owned reader stays fenced until all admitted callbacks finish.
    /// Its runtime caller independently bounds waiting for that reader.
    pub(super) fn drain(&self) {
        let (outstanding, signal) = &*self.outstanding;
        let outstanding = outstanding.lock().unwrap_or_else(|e| e.into_inner());
        drop(
            signal
                .wait_while(outstanding, |count| *count != 0)
                .unwrap_or_else(|e| e.into_inner()),
        );
    }
}

struct ContentCompletion(Arc<(Mutex<usize>, Condvar)>);

impl Drop for ContentCompletion {
    fn drop(&mut self) {
        let (outstanding, signal) = &*self.0;
        *outstanding.lock().unwrap_or_else(|e| e.into_inner()) -= 1;
        signal.notify_all();
    }
}

pub(super) fn content_owner(request: &protocol::HarnessContentRequest) -> (&str, i64, &str) {
    match request {
        protocol::HarnessContentRequest::OpenRequest(request) => (
            &request.session_id,
            request.binding_generation,
            &request.exec_turn_id,
        ),
        protocol::HarnessContentRequest::CloseRequest(request) => (
            &request.session_id,
            request.binding_generation,
            &request.exec_turn_id,
        ),
        protocol::HarnessContentRequest::AbortRequest(request) => (
            &request.session_id,
            request.binding_generation,
            &request.exec_turn_id,
        ),
    }
}

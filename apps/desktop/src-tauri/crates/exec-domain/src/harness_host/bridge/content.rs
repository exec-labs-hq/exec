use super::*;

pub(super) struct ContentJob {
    pub(super) id: String,
    pub(super) request: protocol::HarnessContentRequest,
}

pub(super) struct ContentWorker {
    sender: SyncSender<ContentJob>,
}

impl ContentWorker {
    pub(super) fn spawn(observer: Arc<dyn EventObserver>, writer: Arc<HostWriter>) -> Self {
        let (sender, receiver) = mpsc::sync_channel::<ContentJob>(4);
        let receiver = Arc::new(Mutex::new(receiver));
        for index in 0..2 {
            let observer = observer.clone();
            let writer = writer.clone();
            let receiver = receiver.clone();
            let _ = std::thread::Builder::new()
                .name(format!("artifact-finalizer-{index}"))
                .spawn(move || loop {
                    let job = receiver.lock().unwrap().recv();
                    let Ok(job) = job else { return };
                    let response = observer.content_request(job.request);
                    let frame = host::content_response(job.id, response);
                    let _ = writer.priority(OutboundFrame {
                        line: encode(&frame),
                        label: "content.response",
                    });
                });
        }
        Self { sender }
    }

    pub(super) fn submit(&self, job: ContentJob) -> Result<(), Box<ContentJob>> {
        self.sender.try_send(job).map_err(|error| match error {
            TrySendError::Full(job) | TrySendError::Disconnected(job) => Box::new(job),
        })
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

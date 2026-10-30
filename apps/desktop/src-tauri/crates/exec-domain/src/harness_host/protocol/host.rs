use super::*;

/// Constructors keep wire discriminant literals out of bridge call sites.
pub fn hello() -> HostToHarnessHost {
    HostToHarnessHost::HelloMsg(HarnessHelloMsg {
        t: "hello".into(),
        v: i64::from(HARNESS_PROTOCOL_VERSION),
    })
}

pub fn shutdown() -> HostToHarnessHost {
    HostToHarnessHost::ShutdownMsg(HarnessShutdownMsg {
        t: "shutdown".into(),
    })
}

pub fn request(id: impl Into<String>, payload: HarnessRequest) -> HostToHarnessHost {
    HostToHarnessHost::RequestMsg(HarnessRequestMsg {
        t: "request".into(),
        id: id.into(),
        payload,
    })
}

pub fn content_response(
    id: impl Into<String>,
    result: Result<HarnessContentResponse, HarnessFailure>,
) -> HostToHarnessHost {
    let (ok, payload, error) = match result {
        Ok(payload) => (true, Some(payload), None),
        Err(error) => (false, None, Some(error)),
    };
    HostToHarnessHost::ContentResponseMsg(HarnessContentResponseMsg {
        t: "content_response".into(),
        id: id.into(),
        ok,
        payload,
        error,
    })
}

/// Whether a frame must be written ahead of queued traffic.
///
/// Shutdown, interrupt, and an approval answer are all cases where waiting
/// behind a backlog is the failure. Everything else takes its turn.
pub fn is_priority(frame: &HostToHarnessHost) -> bool {
    match frame {
        HostToHarnessHost::ShutdownMsg(_) => true,
        HostToHarnessHost::RequestMsg(message) => matches!(
            message.payload,
            HarnessRequest::SessionInterruptRequest(_)
                | HarnessRequest::SessionInjectRequest(_)
                | HarnessRequest::SessionRespondRequest(_)
                | HarnessRequest::SessionCloseRequest(_)
        ),
        HostToHarnessHost::ContentResponseMsg(_) => true,
        HostToHarnessHost::HelloMsg(_) => false,
    }
}

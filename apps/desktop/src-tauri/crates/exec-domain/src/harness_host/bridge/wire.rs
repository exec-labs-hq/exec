use super::*;

pub(super) fn encode(frame: &HostToHarnessHost) -> String {
    // Serialising a generated type cannot fail; a panic here would mean the
    // generated schema itself is unserialisable, which a test would have caught.
    let mut line = serde_json::to_string(frame).expect("harness frame serialises");
    line.push('\n');
    line
}

/// A label safe to log: the operation, never its arguments.
pub(super) fn request_label(frame: &HostToHarnessHost) -> &'static str {
    match frame {
        HostToHarnessHost::HelloMsg(_) => "hello",
        HostToHarnessHost::ShutdownMsg(_) => "shutdown",
        HostToHarnessHost::RequestMsg(message) => match message.payload {
            HarnessRequest::InventoryRefreshRequest(_) => "inventory.refresh",
            HarnessRequest::ModelsListRequest(_) => "models.list",
            HarnessRequest::SessionCreateRequest(_) => "session.create",
            HarnessRequest::SessionResumeRequest(_) => "session.resume",
            HarnessRequest::SessionSendRequest(_) => "session.send",
            HarnessRequest::SessionInvokeCommandRequest(_) => "session.invoke_command",
            HarnessRequest::SessionRespondRequest(_) => "session.respond",
            HarnessRequest::SessionInterruptRequest(_) => "session.interrupt",
            HarnessRequest::SessionReconcileRequest(_) => "session.reconcile",
            HarnessRequest::SessionCloseRequest(_) => "session.close",
            HarnessRequest::SessionOutputRequest(_) => "session.output.get",
            HarnessRequest::ConfigurationProbeRequest(_) => "configuration.probe",
            HarnessRequest::SessionInjectRequest(_) => "session.inject",
        },
        HostToHarnessHost::ContentResponseMsg(_) => "content.response",
    }
}

pub(super) fn quarantinable_session_id(request: &HarnessRequest) -> Option<&str> {
    match request {
        HarnessRequest::SessionSendRequest(request) => Some(&request.session_id),
        HarnessRequest::SessionInvokeCommandRequest(request) => Some(&request.session_id),
        HarnessRequest::SessionRespondRequest(request) => Some(&request.session_id),
        HarnessRequest::InventoryRefreshRequest(_)
        | HarnessRequest::ModelsListRequest(_)
        | HarnessRequest::SessionCreateRequest(_)
        | HarnessRequest::SessionResumeRequest(_)
        | HarnessRequest::SessionInterruptRequest(_)
        | HarnessRequest::SessionReconcileRequest(_)
        | HarnessRequest::SessionCloseRequest(_)
        | HarnessRequest::SessionOutputRequest(_)
        | HarnessRequest::ConfigurationProbeRequest(_)
        | HarnessRequest::SessionInjectRequest(_) => None,
    }
}

pub(super) fn request_turn_owner(request: &HarnessRequest) -> Option<(&str, &str)> {
    match request {
        HarnessRequest::SessionSendRequest(request) => {
            Some((&request.session_id, &request.exec_turn_id))
        }
        HarnessRequest::SessionInvokeCommandRequest(request) => {
            Some((&request.session_id, &request.exec_turn_id))
        }
        _ => None,
    }
}

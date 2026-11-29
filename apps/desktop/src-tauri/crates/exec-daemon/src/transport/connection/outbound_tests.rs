use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use super::{
    channels, flush_outbound, OutboundChannels, OutboundFrame, MAX_CONTROL_FRAMES,
    MAX_SESSION_END_FRAMES,
};
use crate::mcp::AppChannel;
use crate::transport::connection::model::ConnectionControls;
use crate::transport::connection::ConnectionIo;

struct RecordingIo(Vec<serde_json::Value>);

impl ConnectionIo for RecordingIo {
    fn set_read_timeout(&mut self, _: Option<Duration>) -> std::io::Result<()> {
        Ok(())
    }

    fn set_write_timeout(&mut self, _: Option<Duration>) -> std::io::Result<()> {
        Ok(())
    }

    fn read_value(&mut self) -> std::io::Result<Option<serde_json::Value>> {
        Ok(None)
    }

    fn write_value(&mut self, value: &serde_json::Value) -> std::io::Result<()> {
        self.0.push(value.clone());
        Ok(())
    }
}

#[test]
fn response_control_frames_precede_a_queued_stream_event() {
    let OutboundChannels {
        session_ends_rx,
        controls_tx,
        controls_rx,
        events_tx,
        events_rx,
        ..
    } = channels();
    events_tx
        .send(OutboundFrame::Event(
            crate::wire::WireEventFrame::new(
                "subscription".to_owned(),
                1,
                "pty-data-terminal".to_owned(),
                serde_json::Value::Null,
                1,
                "owner_stream",
            ),
            None,
        ))
        .unwrap();
    controls_tx
        .send(OutboundFrame::Control(
            serde_json::json!({ "t": "response" }),
        ))
        .unwrap();
    let mut io = RecordingIo(Vec::new());

    flush_outbound(&mut io, &session_ends_rx, &controls_rx, &events_rx).unwrap();

    assert_eq!(io.0[0]["t"], "response");
    assert_eq!(io.0[1]["t"], "event");
}

#[test]
fn terminal_session_end_bypasses_a_full_ordinary_control_queue_exactly_once() {
    let OutboundChannels {
        session_ends_tx,
        session_ends_rx,
        controls_tx,
        controls_rx,
        events_rx,
        ..
    } = channels();
    let app = ConnectionControls {
        controls: controls_tx.clone(),
        session_ends: session_ends_tx,
        terminal_delivery_failed: Arc::new(AtomicBool::new(false)),
    };
    for index in 0..MAX_CONTROL_FRAMES {
        controls_tx
            .send(OutboundFrame::Control(
                serde_json::json!({ "t": "ordinary", "index": index }),
            ))
            .unwrap();
    }

    assert!(app.send_session_ended("session-1".into()));
    let mut io = RecordingIo(Vec::new());
    flush_outbound(&mut io, &session_ends_rx, &controls_rx, &events_rx).unwrap();

    assert_eq!(
        io.0.iter()
            .filter(|frame| frame["t"] == "tool_session_ended")
            .count(),
        1
    );
    assert_eq!(io.0[0]["session"], "session-1");
}

#[test]
fn a_full_terminal_lane_requests_connection_reconciliation() {
    let OutboundChannels {
        session_ends_tx,
        session_ends_rx: _session_ends_rx,
        controls_tx,
        ..
    } = channels();
    let terminal_delivery_failed = Arc::new(AtomicBool::new(false));
    let app = ConnectionControls {
        controls: controls_tx,
        session_ends: session_ends_tx,
        terminal_delivery_failed: terminal_delivery_failed.clone(),
    };
    for index in 0..MAX_SESSION_END_FRAMES {
        assert!(app.send_session_ended(format!("session-{index}")));
    }

    assert!(!app.send_session_ended("overflow".into()));
    assert!(terminal_delivery_failed.load(std::sync::atomic::Ordering::Acquire));
}
#[test]
fn failed_native_cleanup_never_flushes_a_success_reply() {
    let channels = channels();
    channels
        .controls_tx
        .send(OutboundFrame::Control(
            serde_json::json!({"t":"res","result":null}),
        ))
        .unwrap();
    let mut io = RecordingIo(Vec::new());
    let failed = AtomicBool::new(true);
    assert!(super::flush_outbound_guarded(
        &mut io,
        &channels.session_ends_rx,
        &channels.controls_rx,
        &channels.events_rx,
        &failed,
        |_| false,
    )
    .is_err());
    assert!(io.0.is_empty());
}

#[test]
fn scoped_events_queued_before_an_account_epoch_change_are_discarded() {
    let queues = channels();
    let failed = Arc::new(AtomicBool::new(false));
    let controls = Arc::new(ConnectionControls {
        controls: queues.controls_tx.clone(),
        session_ends: queues.session_ends_tx.clone(),
        terminal_delivery_failed: failed.clone(),
    });
    let sessions = crate::capabilities::SessionAuthority::new();
    let principal = exec_domain::VerifiedPrincipal {
        user_id: "owner".into(),
        organization_id: None,
        organization_role: None,
    };
    sessions.bind("fixture".into(), Some(principal.clone()), 2, controls);
    let send = |sequence, session_epoch| {
        queues
            .events_tx
            .send(OutboundFrame::Event(
                crate::wire::WireEventFrame::new(
                    "subscription".into(),
                    sequence,
                    "harness:event".into(),
                    serde_json::json!({ "sequence": sequence }),
                    sequence,
                    "owner_stream",
                ),
                Some(crate::subscribers::EventOwner {
                    user_id: Arc::from("owner"),
                    session_epoch,
                }),
            ))
            .unwrap();
    };
    send(1, 2);
    sessions.update("fixture", 3, Some(principal));
    send(2, 3);
    let permits = |owner: &crate::subscribers::EventOwner| {
        sessions.permits_user_event("fixture", &owner.user_id, owner.session_epoch)
    };
    let mut io = RecordingIo(Vec::new());
    for _ in 0..2 {
        super::flush_outbound_guarded(
            &mut io,
            &queues.session_ends_rx,
            &queues.controls_rx,
            &queues.events_rx,
            &failed,
            permits,
        )
        .unwrap();
    }
    assert_eq!(io.0.len(), 1);
    assert_eq!(io.0[0]["payload"]["sequence"], 2);
}

//! Bounded, priority-aware outbound delivery for one connection.

use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::thread;

use exec_mcp_protocol::limits::MAX_SESSIONS;

use crate::subscribers::Subscriber;
use crate::transport::connection::model::{ConnectionIo, OutboundFrame};
use crate::wire::WireEventFrame;

pub(super) const MAX_CONTROL_FRAMES: usize = 128;
pub(super) const MAX_EVENT_FRAMES: usize = 512;
/// Every live MCP session can end once. If this lane cannot admit a release,
/// the owning connection is closed and the shell reconciles all sessions.
pub(super) const MAX_SESSION_END_FRAMES: usize = MAX_SESSIONS;

pub(super) struct OutboundChannels {
    pub(super) session_ends_tx: SyncSender<OutboundFrame>,
    pub(super) session_ends_rx: Receiver<OutboundFrame>,
    pub(super) controls_tx: SyncSender<OutboundFrame>,
    pub(super) controls_rx: Receiver<OutboundFrame>,
    pub(super) events_tx: SyncSender<OutboundFrame>,
    pub(super) events_rx: Receiver<OutboundFrame>,
}

pub(super) fn send_control<T: serde::Serialize>(
    controls: &SyncSender<OutboundFrame>,
    frame: &T,
) -> std::io::Result<()> {
    let value = serde_json::to_value(frame)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    controls
        .try_send(OutboundFrame::Control(value))
        .map_err(|error| match error {
            TrySendError::Full(_) => std::io::Error::new(
                std::io::ErrorKind::WouldBlock,
                "outbound control queue is full",
            ),
            TrySendError::Disconnected(_) => {
                std::io::Error::new(std::io::ErrorKind::BrokenPipe, "outbound writer stopped")
            }
        })
}

pub(super) fn spawn_event_writer(
    events: SyncSender<OutboundFrame>,
    subscriber: Arc<Subscriber>,
    subscription: Arc<super::SubscriptionState>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || loop {
        let queued = subscriber.drain_blocking();
        if queued.is_empty() {
            return;
        }
        for event in queued {
            let Some((subscription_id, sequence)) = subscription.next() else {
                // Events produced before an explicit attach have no recipient
                // on the protocol lane. The client obtains a fresh snapshot or
                // state read after attaching; owner streams are lossy by design.
                continue;
            };
            let frame = WireEventFrame::new(
                subscription_id,
                sequence,
                event.name,
                event.payload,
                event.cursor,
                event.delivery,
            );
            if events.try_send(OutboundFrame::Event(frame)).is_err() {
                // Keep both queues bounded. A later reconnect must reattach
                // and reconcile rather than silently treating a gap as data.
                continue;
            }
        }
    })
}

/// Flushes terminal releases first, then ordinary control and at most one
/// event. One bounded terminal burst prevents ordinary control starvation.
#[cfg(test)]
pub(super) fn flush_outbound<I: ConnectionIo>(
    io: &mut I,
    session_ends: &Receiver<OutboundFrame>,
    controls: &Receiver<OutboundFrame>,
    events: &Receiver<OutboundFrame>,
) -> std::io::Result<()> {
    flush_outbound_guarded(io, session_ends, controls, events, &AtomicBool::new(false))
}

pub(super) fn flush_outbound_guarded<I: ConnectionIo>(
    io: &mut I,
    session_ends: &Receiver<OutboundFrame>,
    controls: &Receiver<OutboundFrame>,
    events: &Receiver<OutboundFrame>,
    failed: &AtomicBool,
) -> std::io::Result<()> {
    let fence = || {
        if failed.load(Ordering::Acquire) {
            Err(std::io::Error::new(
                std::io::ErrorKind::BrokenPipe,
                "agent-session cleanup could not be delivered",
            ))
        } else {
            Ok(())
        }
    };
    let release = |io: &mut I| -> std::io::Result<()> {
        fence()?;
        for _ in 0..MAX_SESSION_END_FRAMES {
            let Ok(frame) = session_ends.try_recv() else {
                break;
            };
            write_outbound(io, frame)?;
        }
        fence()
    };
    release(io)?;
    while let Ok(frame) = controls.try_recv() {
        // A revoke can queue its terminal fence after the first drain but before its reply.
        // Drain again before every control reply; no success may outrun its native fence.
        release(io)?;
        write_outbound(io, frame)?;
    }
    release(io)?;
    if let Ok(frame) = events.try_recv() {
        write_outbound(io, frame)?;
    }
    Ok(())
}

fn write_outbound<I: ConnectionIo>(io: &mut I, frame: OutboundFrame) -> std::io::Result<()> {
    let value = match frame {
        OutboundFrame::Control(frame) => frame,
        OutboundFrame::Unary(frame) => serde_json::to_value(frame)
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?,
        OutboundFrame::Event(frame) => serde_json::to_value(frame)
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?,
    };
    io.write_value(&value)
}

pub(super) fn channels() -> OutboundChannels {
    let (session_ends_tx, session_ends_rx) = mpsc::sync_channel(MAX_SESSION_END_FRAMES);
    let (controls_tx, controls_rx) = mpsc::sync_channel(MAX_CONTROL_FRAMES);
    let (events_tx, events_rx) = mpsc::sync_channel(MAX_EVENT_FRAMES);
    OutboundChannels {
        session_ends_tx,
        session_ends_rx,
        controls_tx,
        controls_rx,
        events_tx,
        events_rx,
    }
}

#[cfg(test)]
mod tests {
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
            .send(OutboundFrame::Event(crate::wire::WireEventFrame::new(
                "subscription".to_owned(),
                1,
                "pty-data-terminal".to_owned(),
                serde_json::Value::Null,
                1,
                "owner_stream",
            )))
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
            &failed
        )
        .is_err());
        assert!(io.0.is_empty());
    }
}

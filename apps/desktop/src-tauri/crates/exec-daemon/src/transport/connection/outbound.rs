//! Bounded, priority-aware outbound delivery for one connection.

use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::Arc;
use std::thread;

use crate::subscribers::Subscriber;
use crate::transport::connection::model::{ConnectionIo, OutboundFrame};
use crate::wire::WireEventFrame;

pub(super) const MAX_CONTROL_FRAMES: usize = 128;
pub(super) const MAX_EVENT_FRAMES: usize = 512;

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

/// Flushes control first, then at most one event. A read poll invokes this on
/// every iteration, giving response traffic priority without starving streams.
pub(super) fn flush_outbound<I: ConnectionIo>(
    io: &mut I,
    controls: &Receiver<OutboundFrame>,
    events: &Receiver<OutboundFrame>,
) -> std::io::Result<()> {
    while let Ok(frame) = controls.try_recv() {
        write_outbound(io, frame)?;
    }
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

pub(super) fn channels() -> (
    SyncSender<OutboundFrame>,
    Receiver<OutboundFrame>,
    SyncSender<OutboundFrame>,
    Receiver<OutboundFrame>,
) {
    let (controls_tx, controls_rx) = mpsc::sync_channel(MAX_CONTROL_FRAMES);
    let (events_tx, events_rx) = mpsc::sync_channel(MAX_EVENT_FRAMES);
    (controls_tx, controls_rx, events_tx, events_rx)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{channels, flush_outbound, OutboundFrame};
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
        let (controls_tx, controls_rx, events_tx, events_rx) = channels();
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

        flush_outbound(&mut io, &controls_rx, &events_rx).unwrap();

        assert_eq!(io.0[0]["t"], "response");
        assert_eq!(io.0[1]["t"], "event");
    }
}

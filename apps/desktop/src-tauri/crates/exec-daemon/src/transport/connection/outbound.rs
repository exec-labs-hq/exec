//! Bounded, priority-aware outbound delivery for one connection.

use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::thread;

use exec_mcp_protocol::limits::MAX_SESSIONS;

use crate::subscribers::{EventOwner, Subscriber};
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
            if events
                .try_send(OutboundFrame::Event(frame, event.owner))
                .is_err()
            {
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
    flush_outbound_guarded(
        io,
        session_ends,
        controls,
        events,
        &AtomicBool::new(false),
        |_| false,
    )
}

pub(super) fn flush_outbound_guarded<I: ConnectionIo>(
    io: &mut I,
    session_ends: &Receiver<OutboundFrame>,
    controls: &Receiver<OutboundFrame>,
    events: &Receiver<OutboundFrame>,
    failed: &AtomicBool,
    permits_owner: impl Fn(&EventOwner) -> bool,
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
        if !matches!(&frame, OutboundFrame::Event(_, Some(owner)) if !permits_owner(owner)) {
            write_outbound(io, frame)?;
        }
    }
    Ok(())
}

fn write_outbound<I: ConnectionIo>(io: &mut I, frame: OutboundFrame) -> std::io::Result<()> {
    let value = match frame {
        OutboundFrame::Control(frame) => frame,
        OutboundFrame::Unary(frame) => serde_json::to_value(frame)
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?,
        OutboundFrame::Event(frame, _) => serde_json::to_value(frame)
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
#[path = "outbound_tests.rs"]
mod tests;

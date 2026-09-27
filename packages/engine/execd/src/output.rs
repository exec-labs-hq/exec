//! Bounded engine-to-core output lanes and their single stdout writer.
//!
//! Playback receipts use a dedicated lane so that each admitted play retains
//! one terminal-delivery reservation through the writer boundary.

use std::io::Write;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::sync::Arc;

use crate::duplex::Counters;

const CONTROL_OUT_CAPACITY: usize = 64;
const REALTIME_OUT_CAPACITY: usize = 128;
const TERMINAL_OUT_CAPACITY: usize = crate::playback::MAX_ACTIVE_PLAYS;

/// Nonblocking bounded output lanes. Mic frames are explicitly lossy under
/// backpressure; controls have reserved capacity and are never queued behind
/// realtime traffic. Sustained loss is reported through engine metrics.
#[derive(Clone)]
pub(crate) struct Outbox {
    terminal: mpsc::SyncSender<Vec<u8>>,
    control: mpsc::SyncSender<Vec<u8>>,
    realtime: mpsc::SyncSender<Vec<u8>>,
    counters: Arc<Counters>,
}

impl Outbox {
    #[cfg(test)]
    #[allow(clippy::type_complexity)]
    pub(crate) fn test(
        counters: Arc<Counters>,
    ) -> (
        Self,
        mpsc::Receiver<Vec<u8>>,
        mpsc::Receiver<Vec<u8>>,
        mpsc::Receiver<Vec<u8>>,
    ) {
        let (terminal, terminal_rx) = mpsc::sync_channel(TERMINAL_OUT_CAPACITY);
        let (control, control_rx) = mpsc::sync_channel(CONTROL_OUT_CAPACITY);
        let (realtime, realtime_rx) = mpsc::sync_channel(REALTIME_OUT_CAPACITY);
        (
            Self {
                terminal,
                control,
                realtime,
                counters,
            },
            terminal_rx,
            control_rx,
            realtime_rx,
        )
    }

    pub(crate) fn send(&self, message: Vec<u8>) -> Result<(), ()> {
        let realtime = message.get(4).copied() == Some(crate::protocol::MSG_FRAME);
        let result = if realtime {
            self.realtime.try_send(message)
        } else {
            self.control.try_send(message)
        };
        result.map_err(|_| {
            self.counters.outbound_drops.fetch_add(1, Ordering::Relaxed);
        })
    }

    /// Terminal playback outcomes never share the lossy ordinary-control
    /// lane. Capacity equals the live-play bound, so an accepted play can
    /// reserve exactly one receipt. A broken terminal lane stops the engine,
    /// making the process boundary deterministically settle Core's waiters.
    pub(crate) fn send_terminal(&self, message: Vec<u8>) -> Result<(), ()> {
        self.terminal.try_send(message).map_err(|_| {
            self.counters
                .terminal_delivery_failed
                .store(true, Ordering::Release);
            self.counters.run.store(false, Ordering::Release);
        })
    }
}

/// Start the sole stdout owner. Terminal receipts take priority over ordinary
/// controls, which in turn take priority over realtime microphone frames.
pub(crate) fn spawn_writer(counters: Arc<Counters>) -> (Outbox, std::thread::JoinHandle<()>) {
    let (terminal_tx, terminal_rx) = mpsc::sync_channel::<Vec<u8>>(TERMINAL_OUT_CAPACITY);
    let (control_tx, control_rx) = mpsc::sync_channel::<Vec<u8>>(CONTROL_OUT_CAPACITY);
    let (realtime_tx, realtime_rx) = mpsc::sync_channel::<Vec<u8>>(REALTIME_OUT_CAPACITY);
    let outbox = Outbox {
        terminal: terminal_tx,
        control: control_tx,
        realtime: realtime_tx,
        counters: Arc::clone(&counters),
    };
    let writer = std::thread::spawn(move || {
        let stdout = std::io::stdout();
        let mut w = stdout.lock();
        loop {
            let message = match terminal_rx.try_recv() {
                Ok(message) => Some(message),
                Err(mpsc::TryRecvError::Empty) => match control_rx.try_recv() {
                    Ok(message) => Some(message),
                    Err(mpsc::TryRecvError::Empty) => {
                        match realtime_rx.recv_timeout(std::time::Duration::from_millis(5)) {
                            Ok(message) => Some(message),
                            Err(mpsc::RecvTimeoutError::Timeout) => None,
                            Err(mpsc::RecvTimeoutError::Disconnected) => {
                                match control_rx.try_recv() {
                                    Ok(message) => Some(message),
                                    Err(_) => break,
                                }
                            }
                        }
                    }
                    Err(mpsc::TryRecvError::Disconnected) => match realtime_rx.recv() {
                        Ok(message) => Some(message),
                        Err(_) => break,
                    },
                },
                Err(mpsc::TryRecvError::Disconnected) => match control_rx.try_recv() {
                    Ok(message) => Some(message),
                    Err(mpsc::TryRecvError::Empty) => match realtime_rx.recv() {
                        Ok(message) => Some(message),
                        Err(_) => break,
                    },
                    Err(mpsc::TryRecvError::Disconnected) => break,
                },
            };
            let Some(message) = message else { continue };
            if w.write_all(&message).and_then(|_| w.flush()).is_err() {
                counters.run.store(false, Ordering::Relaxed);
                break;
            }
        }
    });
    (outbox, writer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{
        encode_control_out, AecKind, ControlOut, PlayIdentity, PROTOCOL_VERSION,
    };

    #[test]
    fn realtime_saturation_is_lossy_and_preserves_control_capacity() {
        let counters = Arc::new(Counters::new());
        let (outbox, _terminal_rx, control_rx, _realtime_rx) = Outbox::test(Arc::clone(&counters));
        let frame = crate::protocol::encode_mic_frame(&[0_u8; crate::protocol::FRAME_BYTES]);
        for _ in 0..REALTIME_OUT_CAPACITY {
            assert!(outbox.send(frame.clone()).is_ok());
        }
        assert!(outbox.send(frame).is_err());
        assert_eq!(counters.outbound_drops.load(Ordering::Relaxed), 1);

        assert!(outbox
            .send(encode_control_out(&ControlOut::Ready {
                v: PROTOCOL_VERSION,
                aec: AecKind::None,
            }))
            .is_ok());
        assert!(control_rx.try_recv().is_ok());
    }

    #[test]
    fn terminal_lane_reserves_one_receipt_per_active_play_or_stops_engine() {
        let counters = Arc::new(Counters::new());
        let (outbox, terminal_rx, _control_rx, _realtime_rx) = Outbox::test(Arc::clone(&counters));

        for generation in 1..=TERMINAL_OUT_CAPACITY as u64 {
            assert!(outbox
                .send_terminal(encode_control_out(&ControlOut::Played {
                    play: PlayIdentity { id: 5, generation },
                }))
                .is_ok());
        }
        assert!(counters.run.load(Ordering::Acquire));

        // More terminal work than the active-play reservation is a broken
        // invariant. Do not silently discard it: force process death so Core
        // rejects pending work immediately instead of waiting for a watchdog.
        assert!(outbox
            .send_terminal(encode_control_out(&ControlOut::Played {
                play: PlayIdentity {
                    id: 5,
                    generation: TERMINAL_OUT_CAPACITY as u64 + 1,
                },
            }))
            .is_err());
        assert!(!counters.run.load(Ordering::Acquire));
        assert!(counters.terminal_delivery_failed.load(Ordering::Acquire));
        assert_eq!(terminal_rx.try_iter().count(), TERMINAL_OUT_CAPACITY);
    }
}

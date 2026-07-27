//! Process modes and duplex control loop for the `execd` audio engine.
//!
//! What: runs help/version/replay modes, or wires the live audio daemon together
//! and drives the stdin/stdout protocol until shutdown.
//! Data flow: `stdin -> reader thread -> control loop -> decoder/pumps ->
//! detector -> writer thread -> stdout`.
//!
//! Plain English: this file starts the workers that read commands, play audio,
//! capture microphone frames, clean echo, detect speech turns, and send protocol
//! messages back. Barge-in still works by bumping one shared flush counter that
//! all workers check.

use std::collections::HashMap;
use std::io::Write;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::sync::Arc;

use crate::cli::Mode;
use crate::decode::PlayJob;
use crate::duplex::Counters;
use crate::protocol::{encode_control_out, ControlIn, ControlOut, WireIn, PROTOCOL_VERSION};
use crate::ring::OutputRing;

const CONTROL_OUT_CAPACITY: usize = 64;
const REALTIME_OUT_CAPACITY: usize = 128;

/// Nonblocking bounded output lanes. Mic frames are explicitly lossy under
/// backpressure; controls have reserved capacity and are never queued behind
/// realtime traffic. Sustained loss is reported through engine metrics.
#[derive(Clone)]
pub(crate) struct Outbox {
    control: mpsc::SyncSender<Vec<u8>>,
    realtime: mpsc::SyncSender<Vec<u8>>,
    counters: Arc<Counters>,
}

impl Outbox {
    #[cfg(test)]
    pub(crate) fn test(
        counters: Arc<Counters>,
    ) -> (Self, mpsc::Receiver<Vec<u8>>, mpsc::Receiver<Vec<u8>>) {
        let (control, control_rx) = mpsc::sync_channel(CONTROL_OUT_CAPACITY);
        let (realtime, realtime_rx) = mpsc::sync_channel(REALTIME_OUT_CAPACITY);
        (
            Self {
                control,
                realtime,
                counters,
            },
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
}

// --- process dispatch -------------------------------------------------------

/// Run the chosen engine mode and return the process exit code.
pub fn run(mode: Result<Mode, String>) -> i32 {
    match mode {
        Ok(Mode::Help) => {
            println!(
                "execd — Exec audio engine (protocol v{PROTOCOL_VERSION})\n\n\
                 usage:\n  execd              full-duplex on default devices, protocol on stdio\n  \
                 execd --loopback   fake device pair (playback feeds capture) for tests\n  \
                 execd --replay F   run capture pipeline over wav file F, JSON lines out\n  \
                 execd --version    print version"
            );
            0
        }
        Ok(Mode::Version) => {
            println!(
                "execd {} protocol {}",
                env!("CARGO_PKG_VERSION"),
                PROTOCOL_VERSION
            );
            0
        }
        Ok(Mode::Replay(path)) => {
            let stdout = std::io::stdout();
            // Replay has no config channel; model files come from env vars
            // or the ~/.exec/models cache (see detect::model_paths_from_env).
            let models = crate::detect::model_paths_from_env();
            match crate::replay::run_replay(&path, &mut stdout.lock(), &models) {
                Ok(()) => 0,
                Err(e) => {
                    eprintln!("execd --replay: {e}");
                    1
                }
            }
        }
        Ok(Mode::Duplex { loopback }) => run_engine(loopback),
        Err(e) => {
            eprintln!("execd: {e} (try --help)");
            2
        }
    }
}

// --- engine wiring ----------------------------------------------------------

/// Everything that arrives from stdin, pre-parsed by the reader thread.
enum InEvent {
    Msg(WireIn),
    /// Malformed message — reported to the core, engine keeps running.
    Bad(String),
    /// stdin closed (core died or finished) — treated as shutdown.
    Eof,
}

/// Run the full duplex engine until shutdown/EOF. Returns the process exit
/// code. This function owns thread startup order and teardown order — the
/// comments below are the authoritative description of both.
fn run_engine(loopback: bool) -> i32 {
    let counters = Arc::new(Counters::new());

    // Writer thread: sole owner of stdout. Controls and realtime frames have
    // independent bounded lanes so frame pressure cannot starve health,
    // cancellation, or playback receipts.
    let (control_tx, control_rx) = mpsc::sync_channel::<Vec<u8>>(CONTROL_OUT_CAPACITY);
    let (realtime_tx, realtime_rx) = mpsc::sync_channel::<Vec<u8>>(REALTIME_OUT_CAPACITY);
    let out_tx = Outbox {
        control: control_tx,
        realtime: realtime_tx,
        counters: Arc::clone(&counters),
    };
    let writer = {
        let counters = Arc::clone(&counters);
        std::thread::spawn(move || {
            let stdout = std::io::stdout();
            let mut w = stdout.lock();
            loop {
                let message = match control_rx.try_recv() {
                    Ok(message) => Some(message),
                    Err(mpsc::TryRecvError::Empty) => match realtime_rx
                        .recv_timeout(std::time::Duration::from_millis(5))
                    {
                        Ok(message) => Some(message),
                        Err(mpsc::RecvTimeoutError::Timeout) => None,
                        Err(mpsc::RecvTimeoutError::Disconnected) => match control_rx.try_recv() {
                            Ok(message) => Some(message),
                            Err(_) => break,
                        },
                    },
                    Err(mpsc::TryRecvError::Disconnected) => match realtime_rx.recv() {
                        Ok(message) => Some(message),
                        Err(_) => break,
                    },
                };
                let Some(message) = message else { continue };
                if w.write_all(&message).and_then(|_| w.flush()).is_err() {
                    counters.run.store(false, Ordering::Relaxed);
                    break;
                }
            }
        })
    };

    // Reader thread: sole owner of stdin. Parses frames and forwards typed
    // events; never blocks the control loop on partial reads.
    let (in_tx, in_rx) = mpsc::sync_channel::<InEvent>(128);
    std::thread::spawn(move || {
        let stdin = std::io::stdin();
        let mut r = stdin.lock();
        loop {
            match crate::protocol::read_msg(&mut r) {
                Ok(Some((t, payload))) => {
                    let ev = match crate::protocol::parse_wire_in(t, &payload) {
                        Ok(msg) => InEvent::Msg(msg),
                        Err(e) => InEvent::Bad(e),
                    };
                    if in_tx.send(ev).is_err() {
                        break;
                    }
                }
                Ok(None) => {
                    let _ = in_tx.send(InEvent::Eof);
                    break;
                }
                Err(e) => {
                    // A torn stream cannot be resynchronized — bail out.
                    let _ = in_tx.send(InEvent::Bad(format!("protocol stream broken: {e}")));
                    let _ = in_tx.send(InEvent::Eof);
                    break;
                }
            }
        }
    });

    // Handshake: nothing is opened until the core proves it speaks v1.
    loop {
        match in_rx.recv() {
            Ok(InEvent::Msg(WireIn::Control(ControlIn::Hello { v }))) => {
                if v != PROTOCOL_VERSION {
                    let _ = out_tx.send(encode_control_out(&ControlOut::Error {
                        message: format!(
                            "protocol version mismatch: core speaks v{v}, engine speaks v{PROTOCOL_VERSION}"
                        ),
                    }));
                    drop(out_tx);
                    let _ = writer.join();
                    return 2;
                }
                break;
            }
            Ok(InEvent::Msg(_)) => {
                let _ = out_tx.send(encode_control_out(&ControlOut::Error {
                    message: "expected hello as first message".into(),
                }));
            }
            Ok(InEvent::Bad(e)) => {
                let _ = out_tx.send(encode_control_out(&ControlOut::Error { message: e }));
            }
            Ok(InEvent::Eof) | Err(_) => {
                drop(out_tx);
                let _ = writer.join();
                return 0;
            }
        }
    }

    // Devices: real hardware or the loopback fake, decided by the CLI.
    let real = if loopback {
        None
    } else {
        match crate::duplex::discover_devices() {
            Ok(d) => Some(d),
            Err(e) => {
                let _ = out_tx.send(encode_control_out(&ControlOut::Error {
                    message: format!("audio device discovery failed: {e}"),
                }));
                drop(out_tx);
                let _ = writer.join();
                return 1;
            }
        }
    };
    let (in_spec, out_spec) = match &real {
        Some(d) => (d.input_spec.clone(), d.output_spec.clone()),
        None => (
            crate::replay::loopback_spec(),
            crate::replay::loopback_spec(),
        ),
    };

    let ring = Arc::new(OutputRing::new());
    let ((in_prod, in_cons), (dev_prod, dev_cons), (far_prod, far_cons)) =
        crate::duplex::make_rings(&in_spec, &out_spec);
    let aec = crate::aec::create_backend();
    let aec_kind = aec.kind();

    // cpal streams stay on this thread (they are not sendable to others);
    // holding them in this variable is what keeps audio flowing.
    let _streams;
    let mut loopback_thread = None;
    match &real {
        Some(d) => {
            match d.start_streams(Arc::clone(&counters), in_prod, dev_cons, out_tx.clone()) {
                Ok(s) => _streams = Some(s),
                Err(e) => {
                    let _ = out_tx.send(encode_control_out(&ControlOut::Error {
                        message: format!("failed to open audio streams: {e}"),
                    }));
                    drop(out_tx);
                    let _ = writer.join();
                    return 1;
                }
            }
        }
        None => {
            _streams = None;
            loopback_thread = Some(crate::replay::spawn_loopback(
                Arc::clone(&counters),
                dev_cons,
                in_prod,
            ));
        }
    }

    // Decoder worker + a forwarder that turns its error strings into
    // protocol error messages.
    let (job_tx, job_rx) = mpsc::sync_channel::<PlayJob>(16);
    let (dec_err_tx, dec_err_rx) = mpsc::sync_channel::<String>(16);
    let decoder = {
        let (ring, counters) = (Arc::clone(&ring), Arc::clone(&counters));
        std::thread::spawn(move || crate::decode::run_decoder(job_rx, ring, counters, dec_err_tx))
    };
    let err_forwarder = {
        let out_tx = out_tx.clone();
        std::thread::spawn(move || {
            while let Ok(message) = dec_err_rx.recv() {
                let _ = out_tx.send(encode_control_out(&ControlOut::Error { message }));
            }
        })
    };

    // Ready goes out before the pumps start so the first thing the core
    // sees is the handshake reply, then devices, then frames.
    let _ = out_tx.send(encode_control_out(&ControlOut::Ready {
        v: PROTOCOL_VERSION,
        aec: aec_kind,
    }));
    let _ = out_tx.send(encode_control_out(&ControlOut::Devices {
        input: in_spec.name.clone(),
        output: out_spec.name.clone(),
    }));

    let output_pump = {
        let (ring, counters, out_tx) = (Arc::clone(&ring), Arc::clone(&counters), out_tx.clone());
        let out_spec = out_spec.clone();
        std::thread::spawn(move || {
            crate::duplex::run_output_pump(out_spec, ring, counters, dev_prod, far_prod, out_tx)
        })
    };

    // Perception thread (Phase 5): the capture pump hands it every 20 ms
    // frame; it runs VAD + turn detection and owns shipping frames to the
    // core (all frames, or gated around speech when config says so).
    // Config patches reach it on a side channel so model loads and
    // threshold changes never block this control loop.
    let (det_frame_tx, det_frame_rx) = mpsc::sync_channel::<crate::detect::CaptureFrame>(50);
    let (det_cfg_tx, det_cfg_rx) = mpsc::sync_channel::<crate::protocol::ConfigPatch>(8);
    let detector = {
        let out_tx = out_tx.clone();
        std::thread::spawn(move || crate::detect::run_detector(det_frame_rx, det_cfg_rx, out_tx))
    };

    let capture_pump = {
        let (ring, counters, out_tx) = (Arc::clone(&ring), Arc::clone(&counters), out_tx.clone());
        let in_spec = in_spec.clone();
        std::thread::spawn(move || {
            crate::duplex::run_capture_pump(
                in_spec,
                ring,
                counters,
                in_cons,
                far_cons,
                aec,
                Some(det_frame_tx),
                out_tx,
            )
        })
    };

    // --- control loop ------------------------------------------------------
    // Per-utterance chunk pipes: control pushes bytes in, decoder reads out.
    // Dropping a sender is how play_end / flush reach a blocked decoder.
    let mut chunk_pipes: HashMap<u32, mpsc::SyncSender<Vec<u8>>> = HashMap::new();
    // Effective config accumulates here for bookkeeping; the detector
    // thread is what acts on the perception keys (each patch is forwarded).
    let mut config = crate::protocol::ConfigPatch::default();

    while counters.run.load(Ordering::Relaxed) {
        let ev = match in_rx.recv() {
            Ok(ev) => ev,
            Err(_) => break, // reader gone (stdin closed abruptly)
        };
        match ev {
            InEvent::Msg(WireIn::Control(msg)) => match msg {
                ControlIn::Hello { .. } => {
                    let _ = out_tx.send(encode_control_out(&ControlOut::Error {
                        message: "unexpected duplicate hello".into(),
                    }));
                }
                ControlIn::Config(patch) => {
                    config.apply(&patch);
                    // The detector owns acting on perception keys (models,
                    // thresholds, ship gating); forward the raw patch.
                    let _ = det_cfg_tx.try_send(patch);
                }
                ControlIn::Flush => {
                    // Order matters: bump the epoch first so every worker
                    // rejects stale audio, then empty the ring, then close
                    // the chunk pipes so a blocked decoder unblocks.
                    counters.flush_epoch.fetch_add(1, Ordering::Relaxed);
                    ring.flush();
                    chunk_pipes.clear();
                }
                ControlIn::PlayBegin { id, format } => {
                    if chunk_pipes.contains_key(&id) {
                        let _ = out_tx.send(encode_control_out(&ControlOut::Error {
                            message: format!("utterance {id} already active"),
                        }));
                        continue;
                    }
                    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(32);
                    ring.begin(id);
                    chunk_pipes.insert(id, tx);
                    let job = PlayJob {
                        id,
                        format,
                        chunks: rx,
                        generation: counters.flush_epoch.load(Ordering::Relaxed),
                    };
                    if job_tx.try_send(job).is_err() {
                        chunk_pipes.remove(&id);
                        let _ = out_tx.send(encode_control_out(&ControlOut::Error {
                            message: "playback decoder is busy".into(),
                        }));
                    }
                }
                ControlIn::PlayEnd { id } => {
                    // Dropping the sender closes the pipe = end of utterance.
                    chunk_pipes.remove(&id);
                }
                ControlIn::Shutdown => break,
            },
            InEvent::Msg(WireIn::PlayChunk { id, audio }) => {
                // Unknown id = utterance was flushed while chunks were in
                // flight; dropping them silently is the correct outcome.
                if let Some(tx) = chunk_pipes.get(&id) {
                    if tx.try_send(audio).is_err() {
                        chunk_pipes.remove(&id);
                        let _ = out_tx.send(encode_control_out(&ControlOut::Error {
                            message: format!("utterance {id} exceeded the playback buffer"),
                        }));
                    }
                }
            }
            InEvent::Bad(e) => {
                let _ = out_tx.send(encode_control_out(&ControlOut::Error { message: e }));
            }
            InEvent::Eof => break,
        }
    }

    // --- teardown (order is load-bearing) -----------------------------------
    // 1. Stop flag: pumps + loopback exit at their next 5–10 ms tick.
    counters.run.store(false, Ordering::Relaxed);
    // 2. Close job/chunk channels so the decoder finishes its queue and exits.
    drop(job_tx);
    chunk_pipes.clear();
    let _ = output_pump.join();
    // Capture pump exiting drops the detector's frame channel, which is the
    // detector's exit signal; join it after the pump, then drop the config
    // side channel (nobody is left to poll it).
    let _ = capture_pump.join();
    drop(det_cfg_tx);
    let _ = detector.join();
    let _ = decoder.join();
    let _ = err_forwarder.join();
    if let Some(lb) = loopback_thread {
        let _ = lb.join();
    }
    // 3. Streams drop here (audio hardware released)…
    drop(_streams);
    // 4. …then the last out_tx drops, the writer drains its queue and exits.
    drop(out_tx);
    let _ = writer.join();
    // The stdin reader may still be blocked on a read; process exit reaps it.
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn realtime_saturation_is_lossy_and_preserves_control_capacity() {
        let counters = Arc::new(Counters::new());
        let (outbox, control_rx, _realtime_rx) = Outbox::test(Arc::clone(&counters));
        let frame = crate::protocol::encode_mic_frame(&[0_u8; crate::protocol::FRAME_BYTES]);
        for _ in 0..REALTIME_OUT_CAPACITY {
            assert!(outbox.send(frame.clone()).is_ok());
        }
        assert!(outbox.send(frame).is_err());
        assert_eq!(counters.outbound_drops.load(Ordering::Relaxed), 1);

        assert!(outbox
            .send(encode_control_out(&ControlOut::Ready {
                v: PROTOCOL_VERSION,
                aec: crate::protocol::AecKind::None,
            }))
            .is_ok());
        assert!(control_rx.try_recv().is_ok());
    }
}

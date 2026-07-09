//! voxd — Vox's audio engine process. Entry point and control loop.
//!
//! What: parses the CLI (`voxd` = live duplex, `--loopback` = fake devices,
//! `--replay file.wav` = offline capture run), then wires every module
//! together and runs the protocol control loop until shutdown.
//! Why: the TypeScript core cannot do real-time audio; it spawns this
//! binary (src/audio/engineClient.ts) and speaks the engine protocol over
//! stdin/stdout. This file is where all the threads are born.
//! Data flow: `stdin → reader thread → control loop → decoder/pumps →
//! detector → writer thread → stdout`.
//!
//! Plain English: the program is a small team of workers connected by
//! message queues. One worker reads parcels from the core (stdin), the
//! main worker opens them and gives orders, one worker decodes speech
//! audio, two workers pump sound to/from the sound card, one worker
//! listens to the cleaned microphone sound and judges it (is someone
//! talking? are they finished?), and one worker mails parcels back
//! (stdout). Barge-in ("flush") is a shared counter everyone checks: bump
//! it and every worker abandons stale sound at its next glance. When the
//! core closes our stdin or sends `shutdown`, all the workers are told to
//! stop and the process ends cleanly.

mod aec;
mod decode;
mod detect;
mod duplex;
mod protocol;
mod replay;
mod resample;
mod ring;

use decode::PlayJob;
use duplex::Counters;
use protocol::{encode_control_out, ControlIn, ControlOut, WireIn, PROTOCOL_VERSION};
use ring::OutputRing;
use std::collections::HashMap;
use std::io::Write;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::sync::Arc;

/// What the CLI asked for.
enum Mode {
    /// Real devices (default) or `--loopback` fake pair; full protocol on stdio.
    Duplex {
        loopback: bool,
    },
    /// `--replay <wav>`: offline capture pipeline, JSON lines on stdout.
    Replay(String),
    Help,
    Version,
}

fn parse_args(args: &[String]) -> Result<Mode, String> {
    match args {
        [] => Ok(Mode::Duplex { loopback: false }),
        [a] if a == "--loopback" => Ok(Mode::Duplex { loopback: true }),
        [a] if a == "--help" || a == "-h" => Ok(Mode::Help),
        [a] if a == "--version" || a == "-V" => Ok(Mode::Version),
        [a, path] if a == "--replay" => Ok(Mode::Replay(path.clone())),
        other => Err(format!("unrecognized arguments: {}", other.join(" "))),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match parse_args(&args) {
        Ok(Mode::Help) => {
            println!(
                "voxd — Vox audio engine (protocol v{PROTOCOL_VERSION})\n\n\
                 usage:\n  voxd              full-duplex on default devices, protocol on stdio\n  \
                 voxd --loopback   fake device pair (playback feeds capture) for tests\n  \
                 voxd --replay F   run capture pipeline over wav file F, JSON lines out\n  \
                 voxd --version    print version"
            );
            0
        }
        Ok(Mode::Version) => {
            println!(
                "voxd {} protocol {}",
                env!("CARGO_PKG_VERSION"),
                PROTOCOL_VERSION
            );
            0
        }
        Ok(Mode::Replay(path)) => {
            let stdout = std::io::stdout();
            // Replay has no config channel; model files come from env vars
            // or the ~/.vox/models cache (see detect::model_paths_from_env).
            let models = detect::model_paths_from_env();
            match replay::run_replay(&path, &mut stdout.lock(), &models) {
                Ok(()) => 0,
                Err(e) => {
                    eprintln!("voxd --replay: {e}");
                    1
                }
            }
        }
        Ok(Mode::Duplex { loopback }) => run_engine(loopback),
        Err(e) => {
            eprintln!("voxd: {e} (try --help)");
            2
        }
    };
    std::process::exit(code);
}

// --- engine wiring -----------------------------------------------------------

/// Everything that arrives from stdin, pre-parsed by the reader thread.
enum InEvent {
    Msg(WireIn),
    /// Malformed message — reported to the core, engine keeps running.
    Bad(String),
    /// stdin closed (core died or finished) — treated as shutdown.
    Eof,
}

/// Run the full duplex engine until shutdown/EOF. Returns the process exit
/// code. This function owns thread startup order and teardown order —
/// the comments below are the authoritative description of both.
fn run_engine(loopback: bool) -> i32 {
    let counters = Arc::new(Counters::new());

    // Writer thread: sole owner of stdout. Everything anyone wants to send
    // goes through this channel, so messages can never interleave mid-frame.
    let (out_tx, out_rx) = mpsc::channel::<Vec<u8>>();
    let writer = {
        let counters = Arc::clone(&counters);
        std::thread::spawn(move || {
            let stdout = std::io::stdout();
            let mut w = stdout.lock();
            while let Ok(msg) = out_rx.recv() {
                if w.write_all(&msg).and_then(|_| w.flush()).is_err() {
                    // stdout gone = core gone: tell every worker to stop.
                    counters.run.store(false, Ordering::Relaxed);
                    break;
                }
            }
        })
    };

    // Reader thread: sole owner of stdin. Parses frames and forwards typed
    // events; never blocks the control loop on partial reads.
    let (in_tx, in_rx) = mpsc::channel::<InEvent>();
    std::thread::spawn(move || {
        let stdin = std::io::stdin();
        let mut r = stdin.lock();
        loop {
            match protocol::read_msg(&mut r) {
                Ok(Some((t, payload))) => {
                    let ev = match protocol::parse_wire_in(t, &payload) {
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
        match duplex::discover_devices() {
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
        None => (replay::loopback_spec(), replay::loopback_spec()),
    };

    let ring = Arc::new(OutputRing::new());
    let ((in_prod, in_cons), (dev_prod, dev_cons), (far_prod, far_cons)) =
        duplex::make_rings(&in_spec, &out_spec);
    let aec = aec::create_backend();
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
            loopback_thread = Some(replay::spawn_loopback(
                Arc::clone(&counters),
                dev_cons,
                in_prod,
            ));
        }
    }

    // Decoder worker + a forwarder that turns its error strings into
    // protocol error messages.
    let (job_tx, job_rx) = mpsc::channel::<PlayJob>();
    let (dec_err_tx, dec_err_rx) = mpsc::channel::<String>();
    let decoder = {
        let (ring, counters) = (Arc::clone(&ring), Arc::clone(&counters));
        std::thread::spawn(move || decode::run_decoder(job_rx, ring, counters, dec_err_tx))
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
            duplex::run_output_pump(out_spec, ring, counters, dev_prod, far_prod, out_tx)
        })
    };

    // Perception thread (Phase 5): the capture pump hands it every 20 ms
    // frame; it runs VAD + turn detection and owns shipping frames to the
    // core (all frames, or gated around speech when config says so).
    // Config patches reach it on a side channel so model loads and
    // threshold changes never block this control loop.
    let (det_frame_tx, det_frame_rx) = mpsc::channel::<detect::CaptureFrame>();
    let (det_cfg_tx, det_cfg_rx) = mpsc::channel::<protocol::ConfigPatch>();
    let detector = {
        let out_tx = out_tx.clone();
        std::thread::spawn(move || detect::run_detector(det_frame_rx, det_cfg_rx, out_tx))
    };

    let capture_pump = {
        let (ring, counters, out_tx) = (Arc::clone(&ring), Arc::clone(&counters), out_tx.clone());
        let in_spec = in_spec.clone();
        std::thread::spawn(move || {
            duplex::run_capture_pump(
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
    let mut chunk_pipes: HashMap<u32, mpsc::Sender<Vec<u8>>> = HashMap::new();
    // Effective config accumulates here for bookkeeping; the detector
    // thread is what acts on the perception keys (each patch is forwarded).
    let mut config = protocol::ConfigPatch::default();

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
                    let _ = det_cfg_tx.send(patch);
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
                    let (tx, rx) = mpsc::channel::<Vec<u8>>();
                    ring.begin(id);
                    chunk_pipes.insert(id, tx);
                    let job = PlayJob {
                        id,
                        format,
                        chunks: rx,
                        generation: counters.flush_epoch.load(Ordering::Relaxed),
                    };
                    if job_tx.send(job).is_err() {
                        break; // decoder died — unrecoverable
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
                    let _ = tx.send(audio);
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

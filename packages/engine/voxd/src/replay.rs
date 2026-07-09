//! Hardware-free modes: `--replay file.wav` and `--loopback`.
//!
//! What: two ways to run the engine without touching real audio devices.
//! Replay pushes a WAV file through the full capture pipeline (downmix →
//! resample → AEC → 20 ms frames → perception) and prints JSON lines
//! describing what came out — including real `speech_start` / `speech_end`
//! / `turn_end` events when VAD/turn models are available (env vars
//! `VOX_SILERO_MODEL` / `VOX_SMART_TURN_MODEL`, or the `~/.vox/models`
//! cache). Loopback swaps the sound card for a fake one whose speaker
//! feeds straight back into its microphone.
//! Why: CI machines have no microphones. Replay lets golden-audio fixtures
//! assert on perception behavior; loopback exercises the full duplex + AEC
//! path shape end-to-end.
//! Data flow, replay: `wav file → capture pipeline → detector → JSON lines
//! on stdout`.
//! Data flow, loopback: `normal protocol on stdio, but device ring → 40 ms
//! delay → attenuate → input ring instead of real hardware`.
//!
//! Plain English: replay mode is a bench test — pour a recording in one
//! end, read a report out the other, no sound ever plays. Loopback mode is
//! a hall of mirrors — one extra thread pretends to be a sound card ticking
//! every 10 ms, and whatever Vox "plays" comes right back as "heard" sound,
//! quieter and 40 ms later, exactly like a real speaker-to-mic echo. That
//! is the worst case the echo canceller exists for, so it makes a great
//! integration test without any hardware at all.

use crate::aec::{create_backend, AEC_BLOCK};
use crate::detect::{CaptureFrame, DetectConfig, DetectOut, Detector, ModelPaths};
use crate::duplex::Counters;
use crate::protocol::{ControlOut, Metrics, FRAME_SAMPLES, SAMPLE_RATE};
use crate::resample::StreamResampler;
use ringbuf::traits::{Consumer, Producer};
use ringbuf::{HeapCons, HeapProd};
use std::io::Write;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

// --- replay -----------------------------------------------------------------

/// Run the capture pipeline over a WAV file and write one JSON line per
/// protocol message to `out` (stdout in real use, a buffer in tests):
/// `ready`, `devices`, one `{"t":"frame","bytes":640,"rms":…}` metadata
/// line per shipped 20 ms frame (metadata instead of raw PCM so CI logs
/// stay readable), real `event` lines from the perception pipeline when
/// `models` provides model files, and a closing `metrics`. The AEC runs
/// with a silent far end — same code path as live capture, deterministic
/// output.
///
/// NOTE: synthetic/replayed audio validates VAD timing and event plumbing;
/// it cannot validate real semantic endpointing (whether a *human* sounds
/// finished) — that judgement needs a live microphone test.
pub fn run_replay(path: &str, out: &mut impl Write, models: &ModelPaths) -> Result<(), String> {
    let mut reader = hound::WavReader::open(path).map_err(|e| format!("open {path}: {e}"))?;
    let spec = reader.spec();
    let channels = spec.channels as usize;

    // Read the whole file up front — replay fixtures are seconds long, and
    // simplicity beats streaming for a test harness.
    let mono: Vec<f32> = match (spec.sample_format, spec.bits_per_sample) {
        (hound::SampleFormat::Float, 32) => collect_mono(
            reader
                .samples::<f32>()
                .map(|s| s.map_err(|e| e.to_string())),
            channels,
        )?,
        (hound::SampleFormat::Int, bits) if bits <= 32 => {
            // Normalize any integer width to −1..1 by its own full scale.
            let scale = 1.0 / (1i64 << (bits - 1)) as f32;
            collect_mono(
                reader
                    .samples::<i32>()
                    .map(|s| s.map(|v| v as f32 * scale).map_err(|e| e.to_string())),
                channels,
            )?
        }
        (fmt, bits) => return Err(format!("unsupported wav format {fmt:?}/{bits}bit")),
    };

    let mut aec = create_backend();
    write_line(
        out,
        &ControlOut::Ready {
            v: crate::protocol::PROTOCOL_VERSION,
            aec: aec.kind(),
        },
    )?;
    write_line(
        out,
        &ControlOut::Devices {
            input: format!("replay:{path}"),
            output: "none".into(),
        },
    )?;

    // Same perception pipeline as live mode, driven synchronously. Model
    // load failures print as error lines; the replay still emits frames.
    let mut det_outs: Vec<DetectOut> = Vec::new();
    let mut detector = Detector::new(
        DetectConfig {
            silero_model: models.silero.clone(),
            smart_turn_model: models.smart_turn.clone(),
            ..Default::default()
        },
        &mut det_outs,
    );
    let mut frames = 0u64;
    write_det_outs(out, &mut det_outs, &mut frames)?;

    let mut resampler = StreamResampler::new(spec.sample_rate, SAMPLE_RATE);
    let mut at16: Vec<f32> = Vec::with_capacity(mono.len());
    resampler.process(&mono, &mut at16);
    resampler.finish(&mut at16);

    let silent_far = [0i16; AEC_BLOCK];
    let mut block = [0i16; AEC_BLOCK];
    let mut frame: Vec<i16> = Vec::with_capacity(FRAME_SAMPLES);
    for chunk in at16.chunks_exact(AEC_BLOCK) {
        for (dst, src) in block.iter_mut().zip(chunk) {
            *dst = (src.clamp(-1.0, 1.0) * 32767.0) as i16;
        }
        // Silent render keeps the AEC state machine identical to live idle.
        aec.process_render(&silent_far);
        aec.process_capture(&mut block);
        frame.extend_from_slice(&block);
        if frame.len() == FRAME_SAMPLES {
            detector.process_frame(&CaptureFrame::from(frame.clone()), &mut det_outs);
            write_det_outs(out, &mut det_outs, &mut frames)?;
            frame.clear();
        }
    }
    write_line(
        out,
        &ControlOut::Metrics(Metrics {
            frames_captured: frames,
            ring_ms: 0,
            input_overruns: 0,
            output_underruns: 0,
        }),
    )?;
    Ok(())
}

/// Print detector output as JSON lines, in emit order. Shipped frames
/// become `{"t":"frame","bytes":640,"rms":…}` metadata (replay never dumps
/// raw PCM — CI logs must stay readable); events and errors print as their
/// true protocol JSON.
fn write_det_outs(
    out: &mut impl Write,
    det_outs: &mut Vec<DetectOut>,
    frames: &mut u64,
) -> Result<(), String> {
    for det_out in det_outs.drain(..) {
        match det_out {
            DetectOut::Frame(bytes) => {
                let rms = (bytes
                    .chunks_exact(2)
                    .map(|p| {
                        let s = i16::from_le_bytes([p[0], p[1]]) as f64 / 32768.0;
                        s * s
                    })
                    .sum::<f64>()
                    / (bytes.len() / 2) as f64)
                    .sqrt();
                let line = serde_json::json!({
                    "t": "frame",
                    "bytes": bytes.len(),
                    "rms": (rms * 10000.0).round() / 10000.0,
                });
                writeln!(out, "{line}").map_err(|e| e.to_string())?;
                *frames += 1;
            }
            DetectOut::Event {
                kind, confidence, ..
            } => {
                write_line(
                    out,
                    &ControlOut::Event {
                        kind,
                        confidence,
                        echo: None,
                    },
                )?;
            }
            DetectOut::Error(message) => write_line(out, &ControlOut::Error { message })?,
        }
    }
    Ok(())
}

fn collect_mono(
    samples: impl Iterator<Item = Result<f32, String>>,
    channels: usize,
) -> Result<Vec<f32>, String> {
    let mut mono = Vec::new();
    let mut acc = 0.0f32;
    let mut ch = 0usize;
    for s in samples {
        acc += s?;
        ch += 1;
        if ch == channels {
            mono.push(acc / channels as f32);
            acc = 0.0;
            ch = 0;
        }
    }
    Ok(mono)
}

fn write_line(out: &mut impl Write, msg: &ControlOut) -> Result<(), String> {
    // to_string on our own types cannot fail; see encode_control_out.
    let json = serde_json::to_string(msg).expect("ControlOut serializes");
    writeln!(out, "{json}").map_err(|e| e.to_string())
}

// --- loopback ----------------------------------------------------------------

/// Attenuation applied to the fed-back audio (~−6 dB): a believable
/// speaker-to-mic coupling that AEC3 converges on quickly.
const LOOPBACK_GAIN: f32 = 0.5;

/// Simulated acoustic delay between speaker and mic, in 10 ms ticks.
const LOOPBACK_DELAY_TICKS: usize = 4;

/// The `SideSpec` both fake devices report: 16 kHz mono means the pumps'
/// resamplers run in passthrough and the test focuses on the AEC path.
pub fn loopback_spec() -> crate::duplex::SideSpec {
    crate::duplex::SideSpec {
        name: "loopback".into(),
        rate: SAMPLE_RATE,
        channels: 1,
    }
}

/// Spawn the fake sound card: a thread ticking every 10 ms that plays the
/// role of both callbacks — it consumes the device ring like a speaker
/// (honoring flush, counting `samples_played`) and pushes the same audio,
/// delayed and attenuated, into the input ring like a microphone hearing
/// the room. Exits when `counters.run` clears.
pub fn spawn_loopback(
    counters: Arc<Counters>,
    mut dev_cons: HeapCons<f32>,
    mut in_prod: HeapProd<f32>,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let tick = Duration::from_millis(10);
        let block = AEC_BLOCK; // 10 ms at 16 kHz
        let mut out = vec![0f32; block];
        // The "room": a fixed delay line seeded with silence.
        let mut room: std::collections::VecDeque<f32> =
            std::collections::VecDeque::from(vec![0.0; block * LOOPBACK_DELAY_TICKS]);
        let mut last_epoch = counters.flush_epoch.load(Ordering::Relaxed);
        while counters.run.load(Ordering::Relaxed) {
            let epoch = counters.flush_epoch.load(Ordering::Relaxed);
            if epoch != last_epoch {
                last_epoch = epoch;
                dev_cons.clear(); // the "speaker" honors flush like real hw
            }
            let popped = dev_cons.pop_slice(&mut out);
            counters
                .samples_played
                .fetch_add(popped as u64, Ordering::Relaxed);
            out[popped..].fill(0.0); // silence keeps the room's clock honest
            for s in &out {
                room.push_back(*s * LOOPBACK_GAIN);
            }
            // What left the room LOOPBACK_DELAY_TICKS ago reaches the "mic".
            for _ in 0..block {
                let echoed = room.pop_front().unwrap_or(0.0);
                if in_prod.try_push(echoed).is_err() {
                    counters.input_overruns.fetch_add(1, Ordering::Relaxed);
                }
            }
            std::thread::sleep(tick);
        }
    })
}

// --- tests ----------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::AecKind;
    use crate::ring::OutputRing;

    /// Replay smoke: synthesize a wav (silence, then a 1 kHz tone burst),
    /// run the full replay pipeline, and check the JSON lines tell that
    /// story — quiet frames, loud frames, correct bookkeeping.
    #[test]
    fn replay_over_generated_wav_emits_frame_lines() {
        let dir = std::env::temp_dir().join("voxd-replay-test");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tone.wav");
        let spec = hound::WavSpec {
            channels: 2,
            sample_rate: 44_100,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut w = hound::WavWriter::create(&path, spec).unwrap();
        // 0.5 s silence + 0.5 s of 1 kHz tone, stereo.
        for i in 0..44_100 {
            let s = if i < 22_050 {
                0i16
            } else {
                ((i as f32 / 44_100.0 * 1000.0 * std::f32::consts::TAU).sin() * 12_000.0) as i16
            };
            w.write_sample(s).unwrap();
            w.write_sample(s).unwrap();
        }
        w.finalize().unwrap();

        let mut out = Vec::new();
        let no_models = ModelPaths {
            silero: None,
            smart_turn: None,
        };
        run_replay(path.to_str().unwrap(), &mut out, &no_models).unwrap();
        let text = String::from_utf8(out).unwrap();
        let lines: Vec<serde_json::Value> = text
            .lines()
            .map(|l| serde_json::from_str(l).expect("every line is JSON"))
            .collect();

        assert_eq!(lines[0]["t"], "ready");
        assert_eq!(lines[0]["v"], 1);
        assert_eq!(lines[1]["t"], "devices");
        assert!(lines[1]["input"].as_str().unwrap().starts_with("replay:"));
        let frames: Vec<&serde_json::Value> = lines.iter().filter(|l| l["t"] == "frame").collect();
        // 1 s of audio → ~50 frames of 20 ms (resampler edges may eat one).
        assert!(
            (48..=52).contains(&frames.len()),
            "got {} frames",
            frames.len()
        );
        assert!(frames.iter().all(|f| f["bytes"] == 640));
        // The tone half must be much louder than the silent half.
        let rms_of = |f: &&serde_json::Value| f["rms"].as_f64().unwrap();
        let quiet = frames[..20].iter().map(rms_of).sum::<f64>() / 20.0;
        let loud = frames[30..].iter().map(rms_of).sum::<f64>() / (frames.len() - 30) as f64;
        assert!(loud > quiet * 5.0, "quiet {quiet} loud {loud}");
        let metrics = lines.last().unwrap();
        assert_eq!(metrics["t"], "metrics");
        assert_eq!(
            metrics["frames_captured"].as_u64().unwrap() as usize,
            frames.len()
        );

        let _ = std::fs::remove_file(&path);
    }

    /// Replay a fixture wav through the full pipeline (with real models
    /// when available) and return its parsed JSON lines. None = skipped.
    fn replay_fixture(name: &str, with_smart_turn: bool) -> Option<Vec<serde_json::Value>> {
        use crate::detect::test_models::{silero_model_path, smart_turn_model_path};
        let silero = silero_model_path()?;
        let smart_turn = if with_smart_turn {
            Some(smart_turn_model_path()?)
        } else {
            None
        };
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name);
        let mut out = Vec::new();
        run_replay(
            path.to_str().unwrap(),
            &mut out,
            &ModelPaths {
                silero: Some(silero),
                smart_turn,
            },
        )
        .unwrap();
        Some(
            String::from_utf8(out)
                .unwrap()
                .lines()
                .map(|l| serde_json::from_str(l).expect("every line is JSON"))
                .collect(),
        )
    }

    /// Event lines with the index of the frame line they follow — i.e. the
    /// event's position on the 20 ms timeline.
    fn events_with_frame_index(lines: &[serde_json::Value]) -> Vec<(usize, String, Option<f64>)> {
        let mut frame_idx = 0usize;
        let mut evs = Vec::new();
        for line in lines {
            match line["t"].as_str() {
                Some("frame") => frame_idx += 1,
                Some("event") => evs.push((
                    frame_idx,
                    line["kind"].as_str().unwrap().to_string(),
                    line["confidence"].as_f64(),
                )),
                _ => {}
            }
        }
        evs
    }

    /// Full-pipeline perception over the synthetic speech fixture: exactly
    /// speech_start → speech_end → turn_end. The buzz is semantically
    /// meaningless, so the turn model must reject it and the fallback
    /// ceiling (3 s) must close the turn (no confidence on the event).
    ///
    /// These replay tests validate VAD timing and event plumbing on
    /// synthetic audio only — real semantic endpointing quality needs a
    /// human live test. Skipped when the ONNX models are not available.
    #[test]
    fn replay_speech_burst_emits_event_sequence() {
        let Some(lines) = replay_fixture("speech_burst.wav", true) else {
            eprintln!("skipping: perception models not found");
            return;
        };
        assert!(
            !lines.iter().any(|l| l["t"] == "error"),
            "no errors: {lines:?}"
        );
        let evs = events_with_frame_index(&lines);
        assert_eq!(evs.len(), 3, "events: {evs:?}");
        // Voice occupies ≈ frames 50..90 of the 6 s fixture.
        assert_eq!(evs[0].1, "speech_start");
        assert!(
            (53..=75).contains(&evs[0].0),
            "speech_start near frame {}",
            evs[0].0
        );
        assert_eq!(evs[1].1, "speech_end");
        assert!(
            (95..=130).contains(&evs[1].0),
            "speech_end near frame {}",
            evs[1].0
        );
        assert_eq!(evs[2].1, "turn_end");
        assert!(
            (225..=270).contains(&evs[2].0),
            "fallback turn_end near frame {}",
            evs[2].0
        );
        assert_eq!(evs[2].2, None, "fallback carries no confidence");
    }

    /// A real spoken sentence (synthesized TTS in the fixture) must end its
    /// turn *semantically*: turn_end fires at the semantic silence
    /// threshold (~450 ms after the voice stops, far sooner than the 3 s
    /// fallback) and carries a confidence above the completion threshold.
    #[test]
    fn replay_spoken_sentence_ends_turn_semantically() {
        let Some(lines) = replay_fixture("turn_question.wav", true) else {
            eprintln!("skipping: perception models not found");
            return;
        };
        let evs = events_with_frame_index(&lines);
        let kinds: Vec<&str> = evs.iter().map(|(_, k, _)| k.as_str()).collect();
        assert_eq!(kinds, ["speech_start", "speech_end", "turn_end"], "{evs:?}");
        let (turn_frame, _, confidence) = &evs[2];
        // Speech ends ≈ frame 170 (3.4 s); semantic close ≈ +450 ms ≈ frame
        // 192 — crucially before the fallback would fire (≈ frame 320).
        assert!(
            (180..=230).contains(turn_frame),
            "semantic turn_end near frame {turn_frame}"
        );
        let confidence = confidence.expect("semantic turn_end carries confidence");
        assert!(
            confidence > 0.5,
            "completion probability {confidence} above threshold"
        );
    }

    /// Tones and noise floor must produce zero perception events — the
    /// cough/beep non-trigger guarantee.
    #[test]
    fn replay_tone_bursts_emit_no_events() {
        let Some(lines) = replay_fixture("tone_bursts.wav", true) else {
            eprintln!("skipping: perception models not found");
            return;
        };
        assert!(
            !lines.iter().any(|l| l["t"] == "event"),
            "tones must not trigger events: {:?}",
            lines
                .iter()
                .filter(|l| l["t"] == "event")
                .collect::<Vec<_>>()
        );
        // Frames still ship (ship_all defaults true in replay).
        let frames = lines.iter().filter(|l| l["t"] == "frame").count();
        assert!(frames > 190, "got {frames} frames");
    }

    /// Loopback smoke: play a tone through the fake device pair with the
    /// pumps running and confirm (a) frames ship, (b) with WebRTC AEC the
    /// echoed tone is strongly attenuated versus the no-AEC signal.
    #[test]
    fn loopback_feeds_playback_into_capture() {
        let spec = loopback_spec();
        let ring = Arc::new(OutputRing::new());
        let counters = Arc::new(Counters::new());
        let ((in_prod, in_cons), (dev_prod, dev_cons), (far_prod, far_cons)) =
            crate::duplex::make_rings(&spec, &spec);
        let (out_tx, out_rx) = std::sync::mpsc::channel::<Vec<u8>>();

        let lb = spawn_loopback(Arc::clone(&counters), dev_cons, in_prod);
        let op = {
            let (ring, counters, out_tx) =
                (Arc::clone(&ring), Arc::clone(&counters), out_tx.clone());
            let spec = spec.clone();
            std::thread::spawn(move || {
                crate::duplex::run_output_pump(spec, ring, counters, dev_prod, far_prod, out_tx)
            })
        };
        let cp = {
            let (ring, counters) = (Arc::clone(&ring), Arc::clone(&counters));
            let spec = spec.clone();
            std::thread::spawn(move || {
                crate::duplex::run_capture_pump(
                    spec,
                    ring,
                    counters,
                    in_cons,
                    far_cons,
                    create_backend(),
                    None, // loopback test targets the AEC path, not perception
                    out_tx,
                )
            })
        };

        // 2 s of 400 Hz tone through the "speaker".
        let tone: Vec<i16> = (0..SAMPLE_RATE as usize * 2)
            .map(|i| {
                ((i as f32 / SAMPLE_RATE as f32 * 400.0 * std::f32::consts::TAU).sin() * 12000.0)
                    as i16
            })
            .collect();
        ring.begin(1);
        ring.push(1, &tone);
        ring.finish(1);

        // Drain messages until `played` lands. The fake clock drifts a
        // little versus wall time, so poll instead of sleeping a fixed 2 s.
        let mut frames: Vec<Vec<u8>> = Vec::new();
        let mut played_at: Option<usize> = None;
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while std::time::Instant::now() < deadline && played_at.is_none() {
            match out_rx.try_recv() {
                Ok(msg) => match msg[4] {
                    crate::protocol::MSG_FRAME => frames.push(msg[5..].to_vec()),
                    crate::protocol::MSG_CONTROL => {
                        let v: serde_json::Value = serde_json::from_slice(&msg[5..]).unwrap();
                        if v["t"] == "played" {
                            played_at = Some(frames.len());
                        }
                    }
                    other => panic!("unexpected msg type {other}"),
                },
                Err(_) => std::thread::sleep(Duration::from_millis(5)),
            }
        }
        counters.run.store(false, Ordering::Relaxed);
        lb.join().unwrap();
        op.join().unwrap();
        cp.join().unwrap();

        let played_at = played_at.expect("tone utterance completes through the fake device");
        assert!(
            played_at > 60,
            "≈100 frames ship during a 2 s tone, got {played_at}"
        );

        let rms = |f: &Vec<u8>| {
            let mut acc = 0.0f64;
            for pair in f.chunks_exact(2) {
                let s = i16::from_le_bytes([pair[0], pair[1]]) as f64 / 32768.0;
                acc += s * s;
            }
            (acc / (f.len() / 2) as f64).sqrt()
        };
        // Frames just before `played` carry the tail of the tone: the mic
        // heard nothing but echo (~0.13 RMS raw), and by then AEC3 has had
        // >1.5 s to converge. A correctly wired canceller leaves ≤ ~0.01; a
        // broken far-end tap leaves 0.13 — the absolute threshold splits
        // those cleanly and tolerates CI timing wobble.
        let late_slice = &frames[played_at - 30..played_at - 5];
        let late: f64 = late_slice.iter().map(rms).sum::<f64>() / late_slice.len() as f64;
        if create_backend().kind() == AecKind::Webrtc {
            assert!(late < 0.05, "echo not attenuated: late rms {late:.4}");
        }
    }
}

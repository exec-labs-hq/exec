//! Deterministic echo-cancellation check: the speaker and mic advance together, one 10 ms
//! block per step, with no threads and no clock. A loaded CI runner cannot change the result.

use crate::aec::{create_backend, AecBackend, AEC_BLOCK};
use crate::loopback_room::Room;
use crate::protocol::{AecKind, SAMPLE_RATE};

const BLOCKS: usize = 200; // 2 s of 400 Hz tone, as the threaded loopback test plays
const LATE: std::ops::Range<usize> = 125..150; // the tone's tail, 1.25 s or more after the start

fn run(aec: &mut dyn AecBackend, feed_far_end: bool) -> f64 {
    let mut room = Room::new();
    let mut late = Vec::new();
    for n in 0..BLOCKS {
        let mut far = [0i16; AEC_BLOCK];
        for (i, s) in far.iter_mut().enumerate() {
            let t = (n * AEC_BLOCK + i) as f32 / SAMPLE_RATE as f32;
            *s = ((t * 400.0 * std::f32::consts::TAU).sin() * 12000.0) as i16;
        }
        let speaker = far.map(|s| s as f32 / 32768.0);
        let heard = room.step(&speaker);
        let mut mic = heard.map(|s| (s.clamp(-1.0, 1.0) * 32767.0) as i16);
        if feed_far_end {
            aec.process_render(&far);
        }
        aec.process_capture(&mut mic);
        if LATE.contains(&n) {
            let e: f64 = mic.iter().map(|&s| (s as f64 / 32768.0).powi(2)).sum();
            late.push((e / AEC_BLOCK as f64).sqrt());
        }
    }
    late.iter().sum::<f64>() / late.len() as f64
}

#[test]
fn echo_is_cancelled_when_the_far_end_is_fed_and_not_when_it_is_missing() {
    let mut aec = create_backend();
    if aec.kind() != AecKind::Webrtc {
        return;
    }
    let cancelled = run(aec.as_mut(), true);
    assert!(
        cancelled < 0.05,
        "echo not attenuated: late rms {cancelled:.4}"
    );
    // Control: without the far-end reference the same signal is only suppressed to about 0.07 (raw echo is 0.13),
    // so the threshold above really does tell a working canceller from a broken tap.
    let mut broken = create_backend();
    let uncancelled = run(broken.as_mut(), false);
    assert!(
        uncancelled > 0.05,
        "control did not leak the echo: rms {uncancelled:.4}"
    );
}

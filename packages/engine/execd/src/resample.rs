//! Sample-rate conversion between device rates and the protocol's 16 kHz.
//!
//! What: a small streaming wrapper around rubato's windowed-sinc resampler,
//! working on mono f32 audio in arbitrary-size pieces.
//! Why: real devices run at 44.1/48/96 kHz but every byte on the wire is
//! 16 kHz mono s16le — the engine owns that conversion (protocol contract).
//! Data flow: `duplex.rs / decode.rs → StreamResampler.process() → 16 kHz
//! (or device-rate) mono f32`.
//!
//! Plain English: sound is a long list of numbers taken 48 000 times a
//! second (or whatever the device likes); the wire wants the same sound as
//! only 16 000 numbers a second. This object eats numbers in any batch size,
//! keeps a small leftover pile until it has a full 10 ms worth, converts
//! that with a quality filter (windowed sinc — it removes the fizz that
//! naive skipping would add), and appends the result to an output list.
//! When the two rates are equal it just copies. One resampler = one
//! direction of one stream; it is not shared between threads.

use rubato::{
    calculate_cutoff, Resampler, SincFixedIn, SincInterpolationParameters, SincInterpolationType,
    WindowFunction,
};

/// Stateful 16 kHz to 24 kHz PCM converter for the provider uplink.
/// Keeping one instance for the life of capture preserves filter phase across
/// 20 ms frames and avoids the audible seam introduced by per-frame endpoint
/// interpolation.
pub struct UplinkResampler {
    inner: StreamResampler,
    input: Vec<f32>,
    output: Vec<f32>,
    pending: Vec<f32>,
}

impl UplinkResampler {
    pub fn new() -> Self {
        Self {
            inner: StreamResampler::new(
                crate::protocol::SAMPLE_RATE,
                crate::protocol::UPLINK_SAMPLE_RATE,
            ),
            input: Vec::with_capacity(320),
            output: Vec::with_capacity(480),
            pending: Vec::with_capacity(960),
        }
    }

    /// Convert exactly one 20 ms detector frame into one 20 ms provider frame.
    pub fn process_frame(&mut self, input: &[i16]) -> Option<Vec<u8>> {
        debug_assert_eq!(input.len(), 320);
        self.input.clear();
        i16_to_f32(input, &mut self.input);
        self.output.clear();
        self.inner.process(&self.input, &mut self.output);
        self.pending.extend_from_slice(&self.output);
        if self.pending.len() < 480 {
            return None;
        }
        let samples_f32: Vec<f32> = self.pending.drain(..480).collect();
        let mut samples = Vec::with_capacity(samples_f32.len());
        f32_to_i16(&samples_f32, &mut samples);
        let mut bytes = Vec::with_capacity(samples.len() * 2);
        for sample in samples {
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        Some(bytes)
    }

    /// Discard filter history at a privacy boundary. Audio captured before a
    /// mute must never influence the first frame after unmute.
    pub fn reset(&mut self) {
        self.inner = StreamResampler::new(
            crate::protocol::SAMPLE_RATE,
            crate::protocol::UPLINK_SAMPLE_RATE,
        );
        self.input.clear();
        self.output.clear();
        self.pending.clear();
    }
}

/// Streaming mono resampler with internal buffering. Feed any number of
/// samples; matching output accumulates into the caller's `Vec`.
pub struct StreamResampler {
    /// None = rates equal, plain copy (zero latency, zero CPU).
    inner: Option<SincFixedIn<f32>>,
    /// Input samples waiting until a full chunk (10 ms) is available.
    pending: Vec<f32>,
    /// Fixed input chunk size demanded by rubato (10 ms at the input rate).
    chunk: usize,
    /// Pre-allocated rubato input/output buffers, reused every call so the
    /// steady state does no allocation.
    in_buf: Vec<Vec<f32>>,
    out_buf: Vec<Vec<f32>>,
}

impl StreamResampler {
    /// Build a resampler from `from_hz` to `to_hz` (mono). The sinc filter
    /// (len 64, Blackman-Harris window) anti-aliases downsampling — vital
    /// for 48 k→16 k, where naive decimation would fold hiss into speech.
    pub fn new(from_hz: u32, to_hz: u32) -> Self {
        if from_hz == to_hz {
            return Self {
                inner: None,
                pending: Vec::new(),
                chunk: 0,
                in_buf: Vec::new(),
                out_buf: Vec::new(),
            };
        }
        // 10 ms input chunks: small enough for low latency, big enough to
        // keep per-chunk overhead negligible.
        let chunk = (from_hz as usize / 100).max(16);
        let params = SincInterpolationParameters {
            sinc_len: 64,
            f_cutoff: calculate_cutoff(64, WindowFunction::BlackmanHarris2),
            oversampling_factor: 128,
            interpolation: SincInterpolationType::Linear,
            window: WindowFunction::BlackmanHarris2,
        };
        let inner = SincFixedIn::<f32>::new(
            to_hz as f64 / from_hz as f64,
            1.0, // fixed ratio — we never vary playback speed
            params,
            chunk,
            1, // mono; channel mixing happens before resampling
        )
        .expect("valid resampler parameters");
        let out_max = inner.output_frames_max();
        Self {
            inner: Some(inner),
            pending: Vec::with_capacity(chunk * 2),
            chunk,
            in_buf: vec![vec![0.0; chunk]],
            out_buf: vec![vec![0.0; out_max]],
        }
    }

    /// Feed `input` samples; append whatever full chunks convert to `out`.
    /// Leftover input (< 10 ms) waits inside for the next call.
    pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        let Some(inner) = self.inner.as_mut() else {
            out.extend_from_slice(input); // same rate: straight copy
            return;
        };
        self.pending.extend_from_slice(input);
        let mut consumed = 0;
        while self.pending.len() - consumed >= self.chunk {
            self.in_buf[0].copy_from_slice(&self.pending[consumed..consumed + self.chunk]);
            let (_, produced) = inner
                .process_into_buffer(&self.in_buf, &mut self.out_buf, None)
                .expect("chunk sizes are pre-validated");
            out.extend_from_slice(&self.out_buf[0][..produced]);
            consumed += self.chunk;
        }
        self.pending.drain(..consumed);
    }

    /// Flush the pipeline at end-of-stream: pads the tail with silence so the
    /// filter's ~2 ms of internal delay drains out instead of being cut off.
    /// Only call once, when no more input will ever arrive.
    pub fn finish(&mut self, out: &mut Vec<f32>) {
        if self.inner.is_none() {
            return;
        }
        // One full chunk of zeros flushes pending input plus the sinc tail.
        let pad = vec![0.0f32; self.chunk + (self.chunk - self.pending.len() % self.chunk)];
        self.process(&pad, out);
        self.pending.clear();
    }
}

/// Fold interleaved multi-channel f32 down to mono by averaging channels.
/// Averaging (not picking channel 0) keeps speech level stable when a
/// device reports stereo but carries one-sided audio.
pub fn downmix_to_mono(interleaved: &[f32], channels: usize, out: &mut Vec<f32>) {
    if channels <= 1 {
        out.extend_from_slice(interleaved);
        return;
    }
    let scale = 1.0 / channels as f32;
    for frame in interleaved.chunks_exact(channels) {
        out.push(frame.iter().sum::<f32>() * scale);
    }
}

/// Convert f32 samples (nominal −1..1) to the wire's s16le, with clamping so
/// AEC/AGC overshoot cannot wrap around into loud garbage.
pub fn f32_to_i16(input: &[f32], out: &mut Vec<i16>) {
    out.extend(input.iter().map(|s| (s.clamp(-1.0, 1.0) * 32767.0) as i16));
}

/// Convert wire s16le samples to the f32 the DSP code works in.
pub fn i16_to_f32(input: &[i16], out: &mut Vec<f32>) {
    out.extend(input.iter().map(|s| *s as f32 / 32768.0));
}

// --- tests ----------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// Generate `n` samples of a sine at `hz` for a given sample rate.
    fn sine(hz: f32, rate: u32, n: usize) -> Vec<f32> {
        (0..n)
            .map(|i| (i as f32 / rate as f32 * hz * std::f32::consts::TAU).sin() * 0.5)
            .collect()
    }

    fn rms(x: &[f32]) -> f32 {
        (x.iter().map(|s| s * s).sum::<f32>() / x.len() as f32).sqrt()
    }

    /// Count sign changes — a cheap frequency estimate: a clean sine at
    /// `hz` crosses zero 2*hz times per second.
    fn zero_crossings(x: &[f32]) -> usize {
        x.windows(2)
            .filter(|w| (w[0] >= 0.0) != (w[1] >= 0.0))
            .count()
    }

    #[test]
    fn downsample_48k_to_16k_preserves_tone() {
        let mut rs = StreamResampler::new(48_000, 16_000);
        let input = sine(440.0, 48_000, 48_000); // 1 s
        let mut out = Vec::new();
        // Feed in awkward chunk sizes to exercise the pending buffer.
        for chunk in input.chunks(313) {
            rs.process(chunk, &mut out);
        }
        rs.finish(&mut out);
        // 1 s in → ~1 s out at 16 kHz (± a chunk of padding).
        assert!(
            (out.len() as i64 - 16_000).unsigned_abs() < 400,
            "len {}",
            out.len()
        );
        // Steady-state portion keeps amplitude and frequency.
        let core = &out[800..out.len() - 800];
        assert!((rms(core) - 0.3536).abs() < 0.03, "rms {}", rms(core));
        let secs = core.len() as f32 / 16_000.0;
        let hz = zero_crossings(core) as f32 / 2.0 / secs;
        assert!((hz - 440.0).abs() < 5.0, "freq {hz}");
    }

    #[test]
    fn upsample_16k_to_44k1_preserves_tone() {
        let mut rs = StreamResampler::new(16_000, 44_100);
        let input = sine(300.0, 16_000, 16_000);
        let mut out = Vec::new();
        rs.process(&input, &mut out);
        rs.finish(&mut out);
        assert!(
            (out.len() as i64 - 44_100).unsigned_abs() < 1200,
            "len {}",
            out.len()
        );
        let core = &out[2000..out.len() - 2000];
        let secs = core.len() as f32 / 44_100.0;
        let hz = zero_crossings(core) as f32 / 2.0 / secs;
        assert!((hz - 300.0).abs() < 5.0, "freq {hz}");
    }

    #[test]
    fn uplink_resampler_keeps_phase_across_adjacent_frames() {
        let input: Vec<i16> = (0..640).map(|n| n as i16).collect();
        let mut together = UplinkResampler::new();
        assert!(together.process_frame(&input[..320]).is_none());
        let first = together
            .process_frame(&input[320..])
            .expect("the buffered stream emits one exact 20 ms frame");

        let mut continuous = StreamResampler::new(16_000, 24_000);
        let source: Vec<f32> = input
            .iter()
            .map(|sample| *sample as f32 / 32768.0)
            .collect();
        let mut expected = Vec::new();
        continuous.process(&source, &mut expected);
        let mut expected_i16 = Vec::new();
        f32_to_i16(&expected, &mut expected_i16);
        let expected_bytes: Vec<u8> = expected_i16
            .iter()
            .flat_map(|sample| sample.to_le_bytes())
            .collect();

        assert_eq!(first, expected_bytes[..960]);
    }

    #[test]
    fn same_rate_is_bit_exact_passthrough() {
        let mut rs = StreamResampler::new(16_000, 16_000);
        let input = sine(1000.0, 16_000, 1234);
        let mut out = Vec::new();
        rs.process(&input, &mut out);
        assert_eq!(out, input);
    }

    #[test]
    fn downmix_averages_channels() {
        let mut out = Vec::new();
        downmix_to_mono(&[1.0, 0.0, 0.5, 0.5, -1.0, 1.0], 2, &mut out);
        assert_eq!(out, vec![0.5, 0.5, 0.0]);
    }

    #[test]
    fn i16_f32_conversion_clamps_and_roundtrips() {
        let mut f = Vec::new();
        i16_to_f32(&[0, 16384, -32768, 32767], &mut f);
        let mut back = Vec::new();
        f32_to_i16(&f, &mut back);
        assert_eq!(back[0], 0);
        assert!((back[1] - 16384).abs() <= 1);
        // −32768 → −1.0 → −32767: the symmetric scale loses one LSB at the
        // negative rail, which is inaudible and keeps +1.0 from overflowing.
        assert_eq!(back[2], -32767);
        let mut clamped = Vec::new();
        f32_to_i16(&[2.0, -2.0], &mut clamped);
        assert_eq!(clamped, vec![32767, -32767]);
    }
}

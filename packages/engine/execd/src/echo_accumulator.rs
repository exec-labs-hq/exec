//! Running echo statistics for one 20 ms capture frame (mic, far end and canceller output).

use crate::protocol::EchoMetrics;

#[derive(Default)]
pub(crate) struct EchoAccumulator {
    mic_sq: f64,
    far_sq: f64,
    aec_sq: f64,
    dot: f64,
    samples: u32,
}

impl EchoAccumulator {
    pub(crate) fn push_block(&mut self, mic: &[i16], far: &[i16], aec: &[i16]) {
        for ((m, f), a) in mic.iter().zip(far.iter()).zip(aec.iter()) {
            let m = *m as f64 / 32768.0;
            let f = *f as f64 / 32768.0;
            let a = *a as f64 / 32768.0;
            self.mic_sq += m * m;
            self.far_sq += f * f;
            self.aec_sq += a * a;
            self.dot += m * f;
            self.samples += 1;
        }
    }

    pub(crate) fn finish(&self) -> EchoMetrics {
        let n = self.samples.max(1) as f64;
        let denom = (self.mic_sq * self.far_sq).sqrt();
        EchoMetrics {
            mic_rms: (self.mic_sq / n).sqrt(),
            far_rms: (self.far_sq / n).sqrt(),
            aec_rms: (self.aec_sq / n).sqrt(),
            echo_correlation: if denom > 1e-9 {
                (self.dot / denom).abs().clamp(0.0, 1.0)
            } else {
                0.0
            },
        }
    }
}

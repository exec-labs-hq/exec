//! The simulated room between speaker and mic for the hardware-free loopback.
//!
//! Plain English: audio played into the room comes back to the mic quieter and a few
//! milliseconds later. The threaded fake sound card (`replay::spawn_loopback`) and the
//! block-stepped tests use this same type, so the test exercises the real room model.

use crate::aec::AEC_BLOCK;
use std::collections::VecDeque;

/// Attenuation applied to the fed-back audio (about -6 dB): a believable
/// speaker-to-mic coupling that AEC3 converges on quickly.
pub const LOOPBACK_GAIN: f32 = 0.5;

/// Simulated acoustic delay between speaker and mic, in 10 ms blocks.
pub const LOOPBACK_DELAY_TICKS: usize = 4;

/// A fixed delay line seeded with silence.
pub struct Room(VecDeque<f32>);

impl Room {
    pub fn new() -> Self {
        Self(VecDeque::from(vec![0.0; AEC_BLOCK * LOOPBACK_DELAY_TICKS]))
    }

    /// Feed one block played by the speaker; returns the block the mic hears now
    /// (what left the speaker `LOOPBACK_DELAY_TICKS` blocks ago).
    pub fn step(&mut self, speaker: &[f32; AEC_BLOCK]) -> [f32; AEC_BLOCK] {
        self.0.extend(speaker.iter().map(|s| s * LOOPBACK_GAIN));
        let mut heard = [0.0; AEC_BLOCK];
        for h in &mut heard {
            *h = self.0.pop_front().unwrap_or(0.0);
        }
        heard
    }
}

impl Default for Room {
    fn default() -> Self {
        Self::new()
    }
}

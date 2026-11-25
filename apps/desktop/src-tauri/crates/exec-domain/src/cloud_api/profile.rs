//! Trusted image-generation request profile (contracts 13.1).
//!
//! Only the native generation runner can build one. It never widens an ordinary
//! request: the profile is accepted for exactly `POST v1/media/images`.

use std::time::Duration;

use crate::reliability::ServiceError;

/// The original image job deadline. A profile can only be shorter.
pub const IMAGE_POST_DEADLINE: Duration = Duration::from_secs(150);
/// The audio generation job deadline (SL10).
pub const AUDIO_POST_DEADLINE: Duration = Duration::from_secs(240);
/// Maximum generated audio response size (32 MiB).
pub const AUDIO_MAX_BYTES: usize = 32 * 1024 * 1024;
/// Unsuccessful responses keep the ordinary cloud limit.
pub const IMAGE_ERROR_MAX_BYTES: usize = 2 * 1024 * 1024;
const OUTPUT_MAX_BYTES: usize = 50 * 1024 * 1024;
const SUCCESS_SLACK_BYTES: usize = 64 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ImageProfile {
    deadline: Duration,
    count: u8,
}

impl ImageProfile {
    /// `remaining` is the original job deadline minus elapsed time. `count` is the
    /// number of requested images, 1..=4. The profile never exceeds 150 seconds.
    pub fn within(remaining: Duration, count: u8) -> Result<Self, ServiceError> {
        if !(1..=4).contains(&count) {
            return Err(ServiceError::new(
                "invalid_request",
                "Choose between one and four images.",
                false,
            ));
        }
        if remaining.is_zero() {
            return Err(ServiceError::new(
                "timeout",
                "Image generation took too long.",
                false,
            ));
        }
        Ok(Self {
            deadline: remaining.min(IMAGE_POST_DEADLINE),
            count,
        })
    }

    pub fn deadline(self) -> Duration {
        self.deadline
    }

    /// `count * ceil(50 MiB / 3) * 4 + 64 KiB`: base64 of every output plus slack.
    pub fn success_max_bytes(self) -> usize {
        usize::from(self.count) * OUTPUT_MAX_BYTES.div_ceil(3) * 4 + SUCCESS_SLACK_BYTES
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MediaProfile {
    deadline: Duration,
    max_bytes: usize,
}

impl MediaProfile {
    pub fn audio_within(remaining: Duration) -> Result<Self, ServiceError> {
        if remaining.is_zero() {
            return Err(ServiceError::new(
                "timeout",
                "Audio generation took too long.",
                false,
            ));
        }
        Ok(Self {
            deadline: remaining.min(AUDIO_POST_DEADLINE),
            max_bytes: AUDIO_MAX_BYTES,
        })
    }

    pub fn deadline(self) -> Duration {
        self.deadline
    }

    pub fn max_bytes(self) -> usize {
        self.max_bytes
    }
}

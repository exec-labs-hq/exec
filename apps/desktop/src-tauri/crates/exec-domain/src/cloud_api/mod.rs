//! The single bounded, authenticated connection to the Exec API.
//!
//! Every desktop-to-cloud request goes through one client that owns bearer-token
//! admission, finite deadlines, response-size bounds, and safe error mapping.

pub mod orchestration;
pub mod oss_endpoint;

mod client;
mod errors;
mod profile;
mod request;
mod stream_transport;
mod telemetry;
mod transcribe_transport;
mod transport;

#[cfg(test)]
mod metrics_isolation;
#[cfg(test)]
mod profile_tests;
#[cfg(test)]
mod test_server;
#[cfg(test)]
mod tests;

pub use client::CloudApiClient;
pub use profile::{
    ImageProfile, MediaProfile, AUDIO_MAX_BYTES, AUDIO_POST_DEADLINE, IMAGE_ERROR_MAX_BYTES,
    IMAGE_POST_DEADLINE,
};
pub use request::Request;
pub use stream_transport::{send_authorized_stream, StreamFailure, StreamOutcome};
pub use transcribe_transport::{
    send_authorized_transcribe_part, TranscribePartRequest, TranscribePartResponse, TranscribeWord,
    TRANSCRIBE_MAX_PART_BYTES,
};
pub use transport::{send, send_authorized, send_authorized_checked, CloudGateway};

#[cfg(test)]
use client::{CONNECT_TIMEOUT, REQUEST_TIMEOUT};
#[cfg(test)]
use errors::server_error;

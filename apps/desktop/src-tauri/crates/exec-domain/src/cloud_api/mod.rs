//! The single bounded, authenticated connection to the Exec API.
//!
//! Every desktop-to-cloud request goes through one client that owns bearer-token
//! admission, finite deadlines, response-size bounds, and safe error mapping.

pub mod orchestration;
pub mod organizations;

mod client;
mod errors;
mod profile;
mod request;
mod transport;

#[cfg(test)]
mod profile_tests;
#[cfg(test)]
mod test_server;
#[cfg(test)]
mod tests;

pub use client::CloudApiClient;
pub use profile::{ImageProfile, IMAGE_ERROR_MAX_BYTES, IMAGE_POST_DEADLINE};
pub use request::Request;
pub use transport::{send, send_authorized, send_authorized_checked, CloudGateway};

#[cfg(test)]
use client::{CONNECT_TIMEOUT, REQUEST_TIMEOUT};
#[cfg(test)]
use errors::server_error;

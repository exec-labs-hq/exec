//! The single bounded, authenticated connection to the Exec API.
//!
//! Every desktop-to-cloud request goes through one client that owns bearer-token
//! admission, finite deadlines, response-size bounds, and safe error mapping.

pub mod loops;
pub mod orchestration;
pub mod organizations;
pub mod plans;

mod client;
mod errors;
mod request;
mod transport;

#[cfg(test)]
mod tests;

pub use client::CloudApiClient;
pub use request::Request;
pub use transport::{send, send_authorized, CloudGateway};

#[cfg(test)]
use client::{CONNECT_TIMEOUT, REQUEST_TIMEOUT};
#[cfg(test)]
use errors::server_error;

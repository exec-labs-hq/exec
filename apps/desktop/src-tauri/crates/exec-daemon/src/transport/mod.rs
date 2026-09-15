//! The local transport: a user-only socket that carries both protocol lanes.

pub(crate) mod connection;
pub mod frame;
pub mod local;
pub(crate) mod policy;
#[cfg(feature = "remote-test-harness")]
pub mod remote;
pub(crate) mod stream;
pub mod token;

use std::fs;
use std::io::Read;

/// A random, opaque connection identity used to scope owner events.
pub fn random_connection_id() -> String {
    let mut buffer = [0u8; 16];
    if let Ok(mut source) = fs::File::open("/dev/urandom") {
        let _ = source.read_exact(&mut buffer);
    }
    buffer.iter().map(|byte| format!("{byte:02x}")).collect()
}
